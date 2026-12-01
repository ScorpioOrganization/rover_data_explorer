//! The ingest queue: at most `max_parallel_ingests` ingests run at once, the others wait for a
//! permit. Progress goes to the events channel and to the session list (`Ingesting`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use rde_formats::open_source;
use rde_ingest::{IngestEvent, IngestOptions, ProgressSink, SessionKey, TimingConfig, ingest};
use rde_model::EventMessage;
use tokio::sync::{Semaphore, broadcast};

use crate::error::ApiError;
use crate::state::AppState;

/// One queued or running ingest.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Job {
    /// Tells this job from a later one of the same key.
    id: u64,
    /// 0.0 while queued, then the byte fraction of the pipeline.
    progress: f32,
}

/// Key -> job of every queued or running ingest.
#[derive(Debug, Default)]
struct Jobs {
    map: Mutex<HashMap<SessionKey, Job>>,
    next_id: AtomicU64,
}

impl Jobs {
    /// Removes the job of `key` when it is still the job `id`.
    fn finish(&self, key: &SessionKey, id: u64) {
        let mut map = self.map.lock().unwrap_or_else(PoisonError::into_inner);
        if map.get(key).is_some_and(|job| job.id == id) {
            map.remove(key);
        }
    }
}

/// The ingest queue; clones share it.
#[derive(Debug, Clone)]
pub struct IngestQueue {
    permits: Arc<Semaphore>,
    jobs: Arc<Jobs>,
}

/// Forwards the events of one ingest to the broadcast channel and keeps its progress.
struct Sink {
    /// The key the ingest was submitted for (the pipeline computes its own, normally the same).
    key: SessionKey,
    id: u64,
    jobs: Arc<Jobs>,
    events: broadcast::Sender<EventMessage>,
}

impl ProgressSink for Sink {
    fn event(&self, key: &SessionKey, event: IngestEvent) {
        match &event {
            IngestEvent::Progress { fraction } => {
                let mut map = self.jobs.map.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(job) = map.get_mut(&self.key)
                    && job.id == self.id
                {
                    job.progress = fraction.clamp(0.0, 1.0);
                }
            }
            // The cache is committed (or the failure recorded) before `Finished`, so a client
            // that reloads the list on it sees the final status, never `Ingesting`.
            IngestEvent::Finished { .. } => self.jobs.finish(&self.key, self.id),
            _ => {}
        }
        // No receiver (no WebSocket open) is fine.
        let _ = self.events.send(EventMessage {
            session_key: key.clone(),
            event,
        });
    }
}

impl IngestQueue {
    /// A queue that runs at most `max_parallel` ingests at once (at least one).
    pub fn new(max_parallel: usize) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(max_parallel.max(1))),
            jobs: Arc::default(),
        }
    }

    /// Progress of the ingest of `key` while it is queued (0.0) or running.
    pub fn progress(&self, key: &SessionKey) -> Option<f32> {
        self.jobs
            .map
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(key)
            .map(|job| job.progress)
    }

    /// Number of queued and running ingests.
    pub fn len(&self) -> usize {
        self.jobs
            .map
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    /// Whether no ingest is queued or running.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Queues the ingest of `key`, which must be in the session index (the handler looks it up
    /// first, `404 session_not_found` otherwise). Idempotent while the key is queued or running;
    /// an ingested session is ingested again. Must be called inside the tokio runtime.
    pub fn submit(&self, state: &AppState, key: SessionKey) -> Result<(), ApiError> {
        let candidate = state
            .sessions
            .get(&key)
            .ok_or_else(|| ApiError::session_not_found(&key.0))?;
        let id = self.jobs.next_id.fetch_add(1, Ordering::Relaxed);
        {
            let mut map = self.jobs.map.lock().unwrap_or_else(PoisonError::into_inner);
            if map.contains_key(&key) {
                return Ok(());
            }
            map.insert(key.clone(), Job { id, progress: 0.0 });
        }
        let config = &state.config;
        let opts = IngestOptions {
            memory_budget_mib: config.ingest_memory_budget_mib,
            threads: config.effective_threads(),
            timing: TimingConfig {
                periodic_hold_factor: config.timing_periodic_hold_factor,
                on_change_cv: config.timing_on_change_cv,
                outlier_factor: config.timing_outlier_factor,
            },
            registry: Arc::clone(&state.registry),
            semantics: Arc::clone(&state.semantics),
        };
        let cache = state.cache.clone();
        let sink = Sink {
            key: key.clone(),
            id,
            jobs: Arc::clone(&self.jobs),
            events: state.events.clone(),
        };
        let permits = Arc::clone(&self.permits);
        let jobs = Arc::clone(&self.jobs);
        let events = state.events.clone();
        let path = candidate.info.path;
        tokio::spawn(async move {
            // The semaphore is never closed, so `acquire_owned` cannot fail.
            let _permit = permits.acquire_owned().await;
            let job = tokio::task::spawn_blocking(move || match open_source(&path) {
                Ok(source) => ingest(source.as_ref(), &cache, &opts, &sink)
                    .map(|_| ())
                    .map_err(|e| e.to_string()),
                Err(e) => {
                    // The session vanished since it was listed: no ingest started, so the
                    // clients get the end of it here.
                    sink.event(&sink.key, IngestEvent::Finished { ok: false });
                    Err(e.to_string())
                }
            });
            match job.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => tracing::warn!(session = %key.0, "ingest failed: {e}"),
                Err(e) => {
                    // A panic of the ingest: tell the clients it ended.
                    tracing::error!(session = %key.0, "ingest task failed: {e}");
                    let _ = events.send(EventMessage {
                        session_key: key.clone(),
                        event: IngestEvent::Finished { ok: false },
                    });
                }
            }
            // Normally removed with `Finished` already; never leave the key queued for ever.
            jobs.finish(&key, id);
        });
        Ok(())
    }
}

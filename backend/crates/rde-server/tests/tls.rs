//! Optional https (M6.18, decision 0018). The client is a rustls client that trusts exactly the
//! certificate file of the test.

mod common;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use common::{case, config};
use futures_util::StreamExt;
use rde_server::AppState;
use rde_server::config::{Config, ConfigError};
use rde_server::tls::{healthcheck, serve, server_config};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

/// A config over a fresh cache dir (kept alive by the returned guard), https on.
fn https_config() -> (tempfile::TempDir, Config) {
    let cache = tempfile::tempdir().unwrap();
    let config = Config {
        tls_enabled: true,
        ..config(&case("v3_basic"), cache.path())
    };
    (cache, config)
}

struct Server {
    addr: SocketAddr,
    stop: oneshot::Sender<()>,
    done: JoinHandle<std::io::Result<()>>,
}

/// Starts the server the way `main` does, on a free port of 127.0.0.1.
async fn start(config: Config) -> Server {
    let tls = server_config(&config).unwrap();
    let state = AppState::new(config).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel();
    let done = tokio::spawn(serve(listener, tls, state, async move {
        let _ = stopped.await;
    }));
    Server { addr, stop, done }
}

fn cache_cert(cache: &Path) -> PathBuf {
    cache.join("tls/cert.pem")
}

/// A TLS connection that trusts exactly the certificate of `cert_file` and asks for `name`.
async fn connect(
    addr: SocketAddr,
    cert_file: &Path,
    name: &str,
) -> std::io::Result<TlsStream<TcpStream>> {
    let mut roots = rustls::RootCertStore::empty();
    for cert in CertificateDer::pem_file_iter(cert_file).unwrap() {
        roots.add(cert.unwrap()).unwrap();
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut client = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    client.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let tcp = TcpStream::connect(addr).await?;
    let name = ServerName::try_from(name.to_owned()).unwrap();
    TlsConnector::from(Arc::new(client))
        .connect(name, tcp)
        .await
}

/// `GET /api/v1/health` with the given `Host`; returns the whole answer.
async fn get_health<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S, host: &str) -> String {
    let request =
        format!("GET /api/v1/health HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    let _ = stream.read_to_end(&mut answer).await;
    String::from_utf8_lossy(&answer).into_owned()
}

fn assert_ok(answer: &str) {
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    assert!(answer.contains("\"status\":\"ok\""), "{answer}");
}

#[tokio::test]
async fn tls_is_off_by_default() {
    let cache = tempfile::tempdir().unwrap();
    let config = config(&case("v3_basic"), cache.path());
    assert!(!config.tls_enabled);
    assert!(config.tls_cert_file.is_none() && config.tls_key_file.is_none());
    assert!(server_config(&config).unwrap().is_none());
    let server = start(config).await;
    let tcp = TcpStream::connect(server.addr).await.unwrap();
    assert_ok(&get_health(tcp, "localhost").await);
    assert!(!cache.path().join("tls").exists());
}

#[tokio::test]
async fn self_signed_certificate_is_made_once() {
    let (cache, config) = https_config();
    let first = start(config.clone()).await;
    let cert_file = cache_cert(cache.path());
    let cert = std::fs::read(&cert_file).unwrap();
    let key_file = cache.path().join("tls/key.pem");
    let key = std::fs::read(&key_file).unwrap();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o7777;
    assert_eq!(mode(&key_file), 0o600);
    let stream = connect(first.addr, &cert_file, "localhost").await.unwrap();
    assert_ok(&get_health(stream, "localhost").await);

    // A key that became readable by others is closed again at the next start.
    std::fs::set_permissions(&key_file, std::fs::Permissions::from_mode(0o644)).unwrap();
    let second = start(config).await;
    assert_eq!(std::fs::read(&cert_file).unwrap(), cert);
    assert_eq!(std::fs::read(&key_file).unwrap(), key);
    assert_eq!(mode(&key_file), 0o600);
    let stream = connect(second.addr, &cert_file, "localhost").await.unwrap();
    assert_ok(&get_health(stream, "localhost").await);
}

#[tokio::test]
async fn self_signed_names_cover_allowed_hosts() {
    let (cache, mut config) = https_config();
    config.allowed_hosts = vec!["rde.lan".to_owned()];
    let server = start(config.clone()).await;
    let cert_file = cache_cert(cache.path());
    for name in ["rde.lan", "localhost", "127.0.0.1", "::1"] {
        let stream = connect(server.addr, &cert_file, name).await;
        assert!(stream.is_ok(), "{name}: {:?}", stream.err());
    }
    let stream = connect(server.addr, &cert_file, "rde.lan").await.unwrap();
    assert_ok(&get_health(stream, "rde.lan").await);
    assert!(connect(server.addr, &cert_file, "other.lan").await.is_err());
    let old = std::fs::read(&cert_file).unwrap();

    config.allowed_hosts = vec!["other.lan".to_owned(), "[fd00::5]".to_owned()];
    let server = start(config).await;
    assert_ne!(std::fs::read(&cert_file).unwrap(), old);
    for name in ["other.lan", "fd00::5"] {
        assert!(
            connect(server.addr, &cert_file, name).await.is_ok(),
            "{name}"
        );
    }
    assert!(connect(server.addr, &cert_file, "rde.lan").await.is_err());
}

/// Writes a certificate and its key, as a user would give them.
fn write_own_certificate(dir: &Path, name: &str) -> (PathBuf, PathBuf) {
    let made = rcgen::generate_simple_self_signed(vec![name.to_owned()]).unwrap();
    let cert = dir.join("own-cert.pem");
    let key = dir.join("own-key.pem");
    std::fs::write(&cert, made.cert.pem()).unwrap();
    std::fs::write(&key, made.signing_key.serialize_pem()).unwrap();
    (cert, key)
}

#[tokio::test]
async fn given_certificate_is_served() {
    let own = tempfile::tempdir().unwrap();
    let (cert_file, key_file) = write_own_certificate(own.path(), "own.lan");
    let (cache, mut config) = https_config();
    config.tls_cert_file = Some(cert_file.clone());
    config.tls_key_file = Some(key_file);
    let server = start(config).await;
    let stream = connect(server.addr, &cert_file, "own.lan").await.unwrap();
    let (_, session) = stream.get_ref();
    let seen = session.peer_certificates().unwrap()[0].clone();
    assert_eq!(seen, CertificateDer::from_pem_file(&cert_file).unwrap());
    // The client offered h2 first: a WebSocket cannot go over HTTP/2 here.
    assert_eq!(session.alpn_protocol(), Some(&b"http/1.1"[..]));
    assert_ok(&get_health(stream, "localhost").await);
    assert!(!cache.path().join("tls").exists());
}

#[test]
fn one_file_without_the_other_is_a_config_error() {
    for (set, missing) in [
        ("RDE_TLS__CERT_FILE", "tls.key_file"),
        ("RDE_TLS__KEY_FILE", "tls.cert_file"),
    ] {
        let env: HashMap<&str, &str> =
            [(set, "/some/file.pem"), ("RDE_TLS__ENABLED", "true")].into();
        let error = Config::load(&|name| env.get(name).map(|v| (*v).to_owned())).unwrap_err();
        assert!(
            matches!(&error, ConfigError::Invalid { key, .. } if key == missing),
            "{error}"
        );
        assert!(error.to_string().contains(missing), "{error}");
    }
}

/// Runs the server binary with `vars` as its whole `RDE_*` environment until it ends (30 s).
fn run_binary(args: &[&str], vars: &[(&str, &str)]) -> (Option<i32>, String) {
    let mut command = Command::new(env!("CARGO_BIN_EXE_rde-server"));
    command.args(args).env_remove("RUST_LOG");
    for (name, _) in std::env::vars().filter(|(name, _)| name.starts_with("RDE_")) {
        command.env_remove(name);
    }
    command.envs(vars.iter().copied());
    command.stdout(std::process::Stdio::piped());
    command.stderr(std::process::Stdio::piped());
    let mut child = command.spawn().unwrap();
    for _ in 0..600 {
        if child.try_wait().unwrap().is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let output = child.wait_with_output().unwrap();
    let text = [output.stdout, output.stderr].concat();
    (
        output.status.code(),
        String::from_utf8_lossy(&text).into_owned(),
    )
}

#[test]
fn unreadable_certificate_stops_the_start() {
    let own = tempfile::tempdir().unwrap();
    let (cert, key) = write_own_certificate(own.path(), "own.lan");
    let other = tempfile::tempdir().unwrap();
    let (_, other_key) = write_own_certificate(other.path(), "own.lan");
    let absent = own.path().join("absent.pem");
    let write = |name: &str, content: &str| {
        let path = own.path().join(name);
        std::fs::write(&path, content).unwrap();
        path
    };
    let garbage = write("garbage.pem", "TOPSECRET not a pem file\n");
    let broken = write(
        "broken.pem",
        "-----BEGIN PRIVATE KEY-----\nTOPSECRET!!!\n-----END PRIVATE KEY-----\n",
    );
    let half = write("half.pem", "-----BEGIN TOPSECRET\n");
    let not_der = write(
        "not_der.pem",
        "-----BEGIN CERTIFICATE-----\nVE9QU0VDUkVU\n-----END CERTIFICATE-----\n",
    );
    let key_text = std::fs::read_to_string(&key).unwrap();
    let key_line = key_text.lines().nth(1).unwrap();

    for (cert_file, key_file, named) in [
        (&absent, &key, "tls.cert_file"),
        (&garbage, &key, "tls.cert_file"),
        (&half, &key, "tls.cert_file"),
        (&not_der, &key, "tls.cert_file"),
        // Swapped: the key as certificate and the certificate as key.
        (&key, &cert, "tls.cert_file"),
        (&cert, &absent, "tls.key_file"),
        (&cert, &garbage, "tls.key_file"),
        (&cert, &broken, "tls.key_file"),
        (&cert, &half, "tls.key_file"),
        // A key that belongs to another certificate.
        (&cert, &other_key, "tls.key_file"),
    ] {
        let cache = tempfile::tempdir().unwrap();
        let schemas = common::repo().join("schemas");
        let (code, output) = run_binary(
            &[],
            &[
                ("RDE_BIND", "127.0.0.1:0"),
                ("RDE_CACHE_DIR", cache.path().to_str().unwrap()),
                ("RDE_DATA_DIR", own.path().to_str().unwrap()),
                ("RDE_SCHEMAS_DIR", schemas.to_str().unwrap()),
                ("RDE_TLS__ENABLED", "true"),
                ("RDE_TLS__CERT_FILE", cert_file.to_str().unwrap()),
                ("RDE_TLS__KEY_FILE", key_file.to_str().unwrap()),
            ],
        );
        let what = format!("{} + {}", cert_file.display(), key_file.display());
        assert_eq!(code, Some(1), "{what}: {output}");
        assert!(output.contains(named), "{what}: {output}");
        assert!(!output.contains("TOPSECRET"), "{what}: {output}");
        assert!(!output.contains(key_line), "{what}: {output}");
        assert!(!output.contains("listening"), "{what}: {output}");
    }
}

/// Opens `/api/v1/events` over TLS with the given `Origin`.
async fn events_socket(
    addr: SocketAddr,
    cert_file: &Path,
    origin: &str,
) -> Result<
    tokio_tungstenite::WebSocketStream<TlsStream<TcpStream>>,
    tokio_tungstenite::tungstenite::Error,
> {
    let stream = connect(addr, cert_file, "localhost").await.unwrap();
    let url = format!("wss://localhost:{}/api/v1/events", addr.port());
    let mut request = url.into_client_request().unwrap();
    request
        .headers_mut()
        .insert("Origin", origin.parse().unwrap());
    Ok(tokio_tungstenite::client_async(request, stream).await?.0)
}

#[tokio::test]
async fn host_and_origin_checks_hold_over_https() {
    let (cache, config) = https_config();
    let server = start(config).await;
    let cert_file = cache_cert(cache.path());
    let stream = connect(server.addr, &cert_file, "localhost").await.unwrap();
    let answer = get_health(stream, "evil.example").await;
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
    assert!(answer.contains("forbidden_host"), "{answer}");

    let own = format!("https://localhost:{}", server.addr.port());
    assert!(events_socket(server.addr, &cert_file, &own).await.is_ok());
    let refused = events_socket(server.addr, &cert_file, "https://evil.example").await;
    match refused {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            assert_eq!(response.status(), 403);
        }
        other => panic!("expected 403, got {:?}", other.map(|_| "a socket")),
    }
}

#[tokio::test]
async fn graceful_stop_closes_the_events_socket() {
    let (cache, config) = https_config();
    let server = start(config).await;
    let cert_file = cache_cert(cache.path());
    let own = format!("https://localhost:{}", server.addr.port());
    let mut socket = events_socket(server.addr, &cert_file, &own).await.unwrap();
    // What a browser leaves open besides the socket: an idle keep-alive connection, and one
    // that never finishes its handshake.
    let mut idle = connect(server.addr, &cert_file, "localhost").await.unwrap();
    idle.write_all(b"GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .await
        .unwrap();
    let mut buffer = [0u8; 1024];
    assert!(idle.read(&mut buffer).await.unwrap() > 0);
    let _silent = TcpStream::connect(server.addr).await.unwrap();

    server.stop.send(()).unwrap();
    let close = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .expect("no close frame within 5 s");
    match close {
        Some(Ok(Message::Close(Some(frame)))) => assert_eq!(u16::from(frame.code), 1001),
        other => panic!("unexpected {other:?}"),
    }
    drop(socket);
    tokio::time::timeout(Duration::from_secs(5), server.done)
        .await
        .expect("the server did not end within 5 s")
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn healthcheck_works_with_http_and_https() {
    for enabled in [false, true] {
        let (_cache, mut config) = https_config();
        config.tls_enabled = enabled;
        let server = start(config.clone()).await;
        config.bind = server.addr;
        assert!(healthcheck(&config).await, "https {enabled}");
        // The server listens on every address in the image: the check asks the loopback one.
        config.bind = SocketAddr::from(([0, 0, 0, 0], server.addr.port()));
        assert!(healthcheck(&config).await, "https {enabled}, 0.0.0.0");
        // The other scheme gets no answer.
        config.tls_enabled = !enabled;
        assert!(!healthcheck(&config).await, "https {enabled}, wrong scheme");

        let bind = server.addr.to_string();
        let tls = enabled.to_string();
        let vars = [("RDE_BIND", bind.as_str()), ("RDE_TLS__ENABLED", &tls)];
        let (code, output) = run_binary(&["healthcheck"], &vars);
        assert_eq!(code, Some(0), "https {enabled}: {output}");

        server.stop.send(()).unwrap();
        server.done.await.unwrap().unwrap();
        config.tls_enabled = enabled;
        assert!(!healthcheck(&config).await, "https {enabled}, stopped");
        let (code, output) = run_binary(&["healthcheck"], &vars);
        assert_eq!(code, Some(1), "https {enabled}, stopped: {output}");
    }
}

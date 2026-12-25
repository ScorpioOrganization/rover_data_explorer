//! Optional https (decision 0018): the certificate (given, or self signed and kept in the cache),
//! serving, and the client of `rde-server healthcheck`.
//!
//! Nothing of a certificate or key file goes into an error or the log. The errors name the
//! configuration key; the errors of the PEM parser are dropped, they can quote the file.

use std::future::Future;
use std::io;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum_server::Handle;
use axum_server::tls_rustls::RustlsConfig;
use rcgen::{
    CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, KeyPair, KeyUsagePurpose,
};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsConnector;

use crate::config::Config;
use crate::state::AppState;

/// Validity of a self signed certificate: the longest Apple platforms accept.
const VALID_DAYS: i64 = 825;

/// A stop waits this long for open connections over https, below the 10 s of `docker stop`.
const STOP_GRACE: Duration = Duration::from_secs(8);

/// The health check gives up after this, inside the 3 s of the image's `HEALTHCHECK`.
const HEALTHCHECK_TIMEOUT: Duration = Duration::from_millis(2500);

/// Why https cannot start.
#[derive(Debug, thiserror::Error)]
pub enum TlsError {
    /// A problem with a configured file; `key` is its dotted TOML key.
    #[error("{key}: {reason}")]
    File { key: &'static str, reason: String },
    /// The self signed certificate cannot be made or stored.
    #[error("self signed certificate: {0}")]
    SelfSigned(String),
}

/// A certificate chain with its key.
type Identity = (Vec<CertificateDer<'static>>, PrivateKeyDer<'static>);

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// `None` with https off. Else the TLS settings, from `tls.cert_file` and `tls.key_file` or from
/// the self signed certificate in `<cache_dir>/tls/`, which is made when it is not there.
pub fn server_config(config: &Config) -> Result<Option<Arc<ServerConfig>>, TlsError> {
    if !config.tls_enabled {
        return Ok(None);
    }
    let (server, fingerprint) = match (&config.tls_cert_file, &config.tls_key_file) {
        (Some(cert_file), Some(key_file)) => {
            let (chain, key) = load_given(cert_file, key_file)?;
            let fingerprint = fingerprint(&chain[0]);
            let server = build(chain, key).map_err(|_| TlsError::File {
                key: "tls.key_file",
                reason: "does not belong to the certificate of tls.cert_file, or its type is \
                         not supported"
                    .to_owned(),
            })?;
            (server, fingerprint)
        }
        // `Config::load` refuses one file without the other.
        _ => self_signed(config)?,
    };
    tracing::info!("https: certificate SHA-256 fingerprint {fingerprint}");
    Ok(Some(Arc::new(server)))
}

fn build(
    chain: Vec<CertificateDer<'static>>,
    key: PrivateKeyDer<'static>,
) -> Result<ServerConfig, rustls::Error> {
    let mut server = ServerConfig::builder_with_provider(provider())
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(chain, key)?;
    // Not h2: a WebSocket over HTTP/2 needs extended CONNECT, which the events endpoint lacks.
    server.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(server)
}

fn read_file(key: &'static str, path: &Path) -> Result<Vec<u8>, TlsError> {
    std::fs::read(path).map_err(|e| TlsError::File {
        key,
        reason: format!("cannot read the file: {}", e.kind()),
    })
}

fn parse_chain(pem: &[u8]) -> Option<Vec<CertificateDer<'static>>> {
    let chain: Vec<_> = CertificateDer::pem_slice_iter(pem)
        .collect::<Result<_, _>>()
        .ok()?;
    ParsedCertificate::try_from(chain.first()?).ok()?;
    Some(chain)
}

fn load_given(cert_file: &Path, key_file: &Path) -> Result<Identity, TlsError> {
    let chain = parse_chain(&read_file("tls.cert_file", cert_file)?).ok_or(TlsError::File {
        key: "tls.cert_file",
        reason: "not a PEM certificate".to_owned(),
    })?;
    let key =
        PrivateKeyDer::from_pem_slice(&read_file("tls.key_file", key_file)?).map_err(|_| {
            TlsError::File {
                key: "tls.key_file",
                reason: "not an unencrypted PEM private key".to_owned(),
            }
        })?;
    Ok((chain, key))
}

/// `AA:BB:...` of the SHA-256 of the certificate, as browsers show it.
fn fingerprint(cert: &CertificateDer<'_>) -> String {
    let hex: Vec<String> = Sha256::digest(cert.as_ref())
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect();
    hex.join(":")
}

/// `<cache_dir>/tls/meta.json`: what the certificate next to it was made for.
#[derive(Debug, Serialize, Deserialize)]
struct Meta {
    names: Vec<String>,
    /// Unix seconds.
    not_before: i64,
    not_after: i64,
    fingerprint: String,
}

/// The subject names: the loopback names and `allowed_hosts`, sorted, IPv6 without brackets.
fn subject_names(allowed_hosts: &[String]) -> Vec<String> {
    let mut names: Vec<String> = ["localhost", "127.0.0.1", "::1"]
        .into_iter()
        .chain(allowed_hosts.iter().map(String::as_str))
        .map(|host| host.trim_matches(['[', ']']).to_ascii_lowercase())
        .collect();
    names.sort();
    names.dedup();
    names
}

/// The certificate of the cache when it is for `names`, is valid at `now` and belongs to its key;
/// else `None`, and a new one is made.
fn stored(dir: &Path, names: &[String], now: OffsetDateTime) -> Option<(ServerConfig, String)> {
    let meta: Meta = serde_json::from_slice(&std::fs::read(dir.join("meta.json")).ok()?).ok()?;
    let now = now.unix_timestamp();
    // Before `not_before`: made while the clock was ahead.
    if meta.names != names || now < meta.not_before || now >= meta.not_after {
        return None;
    }
    let chain = parse_chain(&std::fs::read(dir.join("cert.pem")).ok()?)?;
    let key_file = dir.join("key.pem");
    let key = PrivateKeyDer::from_pem_slice(&std::fs::read(&key_file).ok()?).ok()?;
    if fingerprint(&chain[0]) != meta.fingerprint {
        return None;
    }
    std::fs::set_permissions(&key_file, std::fs::Permissions::from_mode(0o600)).ok()?;
    Some((build(chain, key).ok()?, meta.fingerprint))
}

/// Writes `dir/name` with `mode` through a temp file (created with mode 0600), so the key is at
/// no time readable by others and never half written.
fn write_file(dir: &Path, name: &str, content: &[u8], mode: u32) -> Result<(), TlsError> {
    let path: PathBuf = dir.join(name);
    let write = || -> io::Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        io::Write::write_all(&mut file, content)?;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(mode))?;
        file.persist(&path).map_err(|e| e.error)?;
        Ok(())
    };
    write()
        .map_err(|e| TlsError::SelfSigned(format!("cannot write {}: {}", path.display(), e.kind())))
}

fn self_signed(config: &Config) -> Result<(ServerConfig, String), TlsError> {
    let dir = config.cache_dir.join("tls");
    let names = subject_names(&config.allowed_hosts);
    let now = OffsetDateTime::now_utc();
    if let Some(found) = stored(&dir, &names, now) {
        return Ok(found);
    }

    let failed = |e: rcgen::Error| TlsError::SelfSigned(e.to_string());
    let mut params = CertificateParams::new(names.clone()).map_err(|_| {
        TlsError::SelfSigned("an allowed_hosts item cannot be a certificate name".to_owned())
    })?;
    params.distinguished_name = DistinguishedName::new();
    params
        .distinguished_name
        .push(DnType::CommonName, "Rover Data Explorer");
    // A day back, for a client whose clock is a little behind.
    params.not_before = now - time::Duration::days(1);
    params.not_after = params.not_before + time::Duration::days(VALID_DAYS);
    params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let key = KeyPair::generate().map_err(failed)?;
    let cert = params.self_signed(&key).map_err(failed)?;
    let meta = Meta {
        names,
        not_before: params.not_before.unix_timestamp(),
        not_after: params.not_after.unix_timestamp(),
        fingerprint: fingerprint(cert.der()),
    };

    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .map_err(|e| {
            TlsError::SelfSigned(format!("cannot create {}: {}", dir.display(), e.kind()))
        })?;
    write_file(&dir, "key.pem", key.serialize_pem().as_bytes(), 0o600)?;
    write_file(&dir, "cert.pem", cert.pem().as_bytes(), 0o644)?;
    let text = serde_json::to_vec(&meta).map_err(|e| TlsError::SelfSigned(e.to_string()))?;
    write_file(&dir, "meta.json", &text, 0o644)?;
    tracing::info!(dir = %dir.display(), "made a new self signed certificate");

    let key = PrivateKeyDer::try_from(key.serialize_der())
        .map_err(|e| TlsError::SelfSigned(e.to_owned()))?;
    let server =
        build(vec![cert.der().clone()], key).map_err(|e| TlsError::SelfSigned(e.to_string()))?;
    Ok((server, meta.fingerprint))
}

/// Serves the app on `listener`, https when `tls` is there, until `stop` resolves. Then the events
/// sockets are closed (`AppState::shutdown`) and the open requests finish.
pub async fn serve(
    listener: TcpListener,
    tls: Option<Arc<ServerConfig>>,
    state: AppState,
    stop: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let app = crate::router(state.clone());
    // The events WebSockets never end by themselves; the graceful shutdown waits for every open
    // connection.
    let stop = async move {
        stop.await;
        state.shutdown();
    };
    let Some(tls) = tls else {
        return axum::serve(listener, app)
            .with_graceful_shutdown(stop)
            .await;
    };
    let handle = Handle::<SocketAddr>::new();
    let server =
        axum_server::from_tcp_rustls(listener.into_std()?, RustlsConfig::from_config(tls))?
            .handle(handle.clone())
            .serve(app.into_make_service());
    tokio::pin!(server);
    tokio::select! {
        result = &mut server => result,
        () = stop => {
            handle.graceful_shutdown(Some(STOP_GRACE));
            server.await
        }
    }
}

/// Accepts any certificate: the health check asks its own server, and only whether it answers.
#[derive(Debug)]
struct AnyCertificate(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// Whether `GET /api/v1/health` over `stream` answers ok.
async fn ask_health<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S) -> bool {
    let request = "GET /api/v1/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    if stream.write_all(request.as_bytes()).await.is_err() {
        return false;
    }
    let mut answer = Vec::new();
    // A connection closed without a TLS close_notify is an error after the whole answer.
    let _ = stream.read_to_end(&mut answer).await;
    let answer = String::from_utf8_lossy(&answer);
    answer.starts_with("HTTP/1.1 200") && answer.contains("\"status\":\"ok\"")
}

/// `rde-server healthcheck`: asks the server on the port of `config.bind`, with the scheme of the
/// configuration and without verifying the certificate.
pub async fn healthcheck(config: &Config) -> bool {
    let mut addr = config.bind;
    if addr.ip().is_unspecified() {
        addr.set_ip(match addr {
            SocketAddr::V4(_) => Ipv4Addr::LOCALHOST.into(),
            SocketAddr::V6(_) => Ipv6Addr::LOCALHOST.into(),
        });
    }
    let check = async {
        let Ok(tcp) = TcpStream::connect(addr).await else {
            return false;
        };
        if !config.tls_enabled {
            return ask_health(tcp).await;
        }
        let provider = provider();
        let Ok(builder) = ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
        else {
            return false;
        };
        let client = builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCertificate(provider)))
            .with_no_client_auth();
        let name = ServerName::IpAddress(addr.ip().into());
        match TlsConnector::from(Arc::new(client))
            .connect(name, tcp)
            .await
        {
            Ok(stream) => ask_health(stream).await,
            Err(_) => false,
        }
    };
    tokio::time::timeout(HEALTHCHECK_TIMEOUT, check)
        .await
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_expired_certificate_is_not_used_again() {
        let cache = tempfile::tempdir().unwrap();
        let config = Config {
            cache_dir: cache.path().to_path_buf(),
            tls_enabled: true,
            ..Config::defaults(crate::config::Profile::Default)
        };
        let (_, first) = self_signed(&config).unwrap();
        let dir = cache.path().join("tls");
        let names = subject_names(&[]);
        let now = OffsetDateTime::now_utc();
        let in_days = |days| now + time::Duration::days(days);
        // 825 days from a day ago.
        assert!(stored(&dir, &names, in_days(823)).is_some());
        assert!(stored(&dir, &names, in_days(825)).is_none());
        // Made a day back: a clock further back than that would be refused by a browser.
        assert!(stored(&dir, &names, in_days(-2)).is_none());

        // The next start makes a new one.
        let mut meta: Meta =
            serde_json::from_slice(&std::fs::read(dir.join("meta.json")).unwrap()).unwrap();
        meta.not_after = now.unix_timestamp() - 1;
        std::fs::write(dir.join("meta.json"), serde_json::to_vec(&meta).unwrap()).unwrap();
        let (_, second) = self_signed(&config).unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn a_damaged_or_foreign_key_makes_a_new_certificate() {
        let cache = tempfile::tempdir().unwrap();
        let config = Config {
            cache_dir: cache.path().to_path_buf(),
            tls_enabled: true,
            ..Config::defaults(crate::config::Profile::Default)
        };
        let (_, first) = self_signed(&config).unwrap();
        let key = cache.path().join("tls/key.pem");
        std::fs::write(&key, KeyPair::generate().unwrap().serialize_pem()).unwrap();
        let (_, second) = self_signed(&config).unwrap();
        assert_ne!(first, second);
        std::fs::write(&key, "half").unwrap();
        let (_, third) = self_signed(&config).unwrap();
        assert_ne!(second, third);
    }

    #[test]
    fn subject_names_are_stable() {
        let hosts = |items: &[&str]| items.iter().map(|h| (*h).to_owned()).collect::<Vec<_>>();
        let names = subject_names(&hosts(&["RDE.lan", "[fd00::5]", "localhost"]));
        assert_eq!(
            names,
            ["127.0.0.1", "::1", "fd00::5", "localhost", "rde.lan"]
        );
        assert_eq!(
            subject_names(&hosts(&["b", "a"])),
            subject_names(&hosts(&["a", "b", "a"]))
        );
    }
}

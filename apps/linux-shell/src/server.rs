use crate::Result;
use serde_json::{Value, json};
use soup::{
    Message, MessageFlags, Session, gio,
    glib::{Bytes, translate::IntoGlib},
    prelude::SessionExt,
};
use std::{
    env, fs,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{self, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use url::Url;

const DEFAULT_SERVER: &str = "http://127.0.0.1:8787";

pub fn configure(home: &Path, cli: Option<String>, environment: Option<String>) -> Result<Url> {
    let config = home.join(".config/flesh/desktop.json");
    let save = cli.is_some();
    let raw = cli
        .or(environment)
        .or_else(|| Some(settings(home)["server_url"].as_str()?.to_owned()))
        .unwrap_or_default();
    let raw = raw.trim();
    let url = Url::parse(if raw.is_empty() { DEFAULT_SERVER } else { raw })?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "Expected an HTTP(S) server base URL without credentials, query or fragment".into(),
        );
    }
    if save {
        fs::create_dir_all(home.join(".config/flesh"))?;
        let mut data = settings(home);
        if !data.is_object() {
            data = json!({});
        }
        data["server_url"] = json!(url.as_str().trim_end_matches('/'));
        fs::write(config, data.to_string())?;
    }
    Ok(url)
}

fn settings(home: &Path) -> Value {
    fs::read(home.join(".config/flesh/desktop.json"))
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default()
}

/// Off unless requested. FLESH_TRAY overrides the saved setting.
pub fn tray_enabled(home: &Path, environment: Option<&str>) -> bool {
    match environment {
        Some(value) => value == "1",
        None => settings(home)["tray"] == true,
    }
}

pub fn is_local(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
}

fn start_daemon(home: &Path, port: u16) -> Result<()> {
    let bin = env::current_exe()?.with_file_name("flesh-daemon");
    let install = env::var_os("FLESH_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".flesh"));
    let daemon = env::var_os("FLESH_DAEMON_BIN")
        .map(PathBuf::from)
        .into_iter()
        .chain([
            install.join("bin/flesh-daemon"),
            home.join(".local/bin/flesh-daemon"),
            bin,
        ])
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
        .ok_or("Cannot find flesh-daemon. Set FLESH_DAEMON_BIN to its executable path.")?;

    let web = env::var_os("FLESH_WEB_ROOT")
        .map(PathBuf::from)
        .into_iter()
        .chain([
            install.join("web"),
            home.join(".local/share/flesh/web"),
            daemon.with_file_name("../web"),
        ])
        .find(|p| p.join("index.html").is_file())
        .ok_or("Cannot find the installed FLESH web assets. Set FLESH_WEB_ROOT.")?;

    let mut cmd = Command::new(daemon);
    cmd.arg("--port").arg(port.to_string());
    cmd.arg("--web-root").arg(web);

    fs::create_dir_all(home.join(".cache/flesh"))?;
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join(".cache/flesh/daemon.log"))?;
    let mut child = cmd
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .spawn()?;
    // The daemon outlives the window. Reap it if it exits first.
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Turn a launcher argument into a pairing URI or an absolute path.
pub fn resolve(arg: &str) -> Result<String> {
    if arg.starts_with("flesh-pair://") {
        return Ok(arg.to_owned());
    }
    let path = if arg.starts_with("file://") {
        Url::parse(arg)?
            .to_file_path()
            .map_err(|_| "Expected a local file URI")?
    } else {
        path::absolute(arg)?
    };
    Ok(path.to_str().ok_or("Invalid UTF-8 path")?.to_owned())
}

fn action(target: &str) -> (&'static str, Value) {
    if target.starts_with("flesh-pair://") {
        ("mesh/join", json!({"uri": target}))
    } else {
        ("projects/open", json!({"path": target}))
    }
}

// Bind the credential to the exact origin. A remote --server must never
// receive the local daemon's owner token, even on a redirect.
pub fn owner_token(home: &Path, url: &Url) -> Option<String> {
    let path = if is_local(url) && url.scheme() == "http" && url.port() == Some(8787) {
        home.join(".config/flesh/mesh/owner.header")
    } else if url.scheme() == "https" || (is_local(url) && url.scheme() == "http") {
        let authority = &url[url::Position::BeforeHost..url::Position::AfterPort];
        home.join(".config/flesh/owners")
            .join(format!("{authority}.header"))
    } else {
        return None;
    };
    let raw = fs::read_to_string(path).ok()?;
    let token = raw.trim().strip_prefix("Authorization: Bearer ")?;
    (token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())).then(|| token.to_owned())
}

pub fn connect(home: &Path, url: &Url, actions: Vec<String>) -> Result<()> {
    let api = format!("{}/api", url.as_str().trim_end_matches('/'));
    let session = Session::builder().timeout(1).build();
    if is_local(url) {
        let healthy = || -> Result<bool> {
            let req = Message::new("GET", &format!("{api}/health"))?;
            req.set_flags(MessageFlags::NO_REDIRECT);
            session.send_and_read(&req, gio::Cancellable::NONE)?;
            Ok(req.status() == soup::Status::Ok)
        };
        if !healthy().unwrap_or(false) {
            start_daemon(
                home,
                url.port_or_known_default().ok_or("Missing server port")?,
            )?;
            let deadline = Instant::now() + Duration::from_secs(3);
            while !healthy().unwrap_or(false) {
                if Instant::now() >= deadline {
                    return Err(format!(
                        "Daemon unavailable at {url}. Check ~/.cache/flesh/daemon.log"
                    )
                    .into());
                }
                thread::sleep(Duration::from_millis(100));
            }
        }
    }

    session.set_timeout(15);
    for target in actions {
        let (endpoint, body) = action(&target);
        let req = Message::new("POST", &format!("{api}/{endpoint}"))?;
        // Never forward a pairing invite or project path to a redirect target.
        req.set_flags(MessageFlags::NO_REDIRECT);
        let token = owner_token(home, url).ok_or("Missing owner credential for this server")?;
        req.request_headers()
            .ok_or("Missing request headers")?
            .replace("Authorization", &format!("Bearer {token}"));
        req.set_request_body_from_bytes(
            Some("application/json"),
            Some(&Bytes::from_owned(serde_json::to_vec(&body)?)),
        );
        session.send_and_read(&req, gio::Cancellable::NONE)?;
        let status = req.status().into_glib();
        if !(200..300).contains(&status) {
            return Err(format!("POST /api/{endpoint} returned HTTP {status}").into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_hosts_are_matched_exactly() {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            assert!(is_local(
                &Url::parse(&format!("http://{host}:8787")).unwrap()
            ));
        }
        for host in [
            "127.0.0.10",
            "localhost.example.org",
            "127.0.0.1.example.org",
        ] {
            assert!(!is_local(
                &Url::parse(&format!("http://{host}:8787")).unwrap()
            ));
        }
    }

    #[test]
    fn only_cli_selection_replaces_saved_server() {
        let home = env::temp_dir().join(format!("flesh-desktop-test-{}", std::process::id()));
        fs::create_dir(&home).unwrap();
        let cli = "https://example.org:8787/";
        let other = "http://localhost:9000/";
        let config = home.join(".config/flesh/desktop.json");
        assert_eq!(
            configure(&home, None, None).unwrap().as_str(),
            "http://127.0.0.1:8787/"
        );
        assert!(!config.exists());
        assert_eq!(
            configure(&home, Some(cli.into()), Some(other.into()))
                .unwrap()
                .as_str(),
            cli
        );
        assert_eq!(
            configure(&home, None, Some(other.into())).unwrap().as_str(),
            other
        );
        assert!(configure(&home, Some("file:///tmp".into()), None).is_err());
        assert_eq!(configure(&home, None, None).unwrap().as_str(), cli);

        assert!(!tray_enabled(&home, None));
        assert!(tray_enabled(&home, Some("1")));
        fs::write(&config, r#"{"tray": true}"#).unwrap();
        configure(&home, Some(cli.into()), None).unwrap();
        assert_eq!(configure(&home, None, None).unwrap().as_str(), cli);
        assert!(tray_enabled(&home, None));
        assert!(!tray_enabled(&home, Some("0")));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn owner_token_is_scoped_to_the_daemon_origin() {
        let home = env::temp_dir().join(format!("flesh-token-test-{}", std::process::id()));
        let dir = home.join(".config/flesh/mesh");
        fs::create_dir_all(&dir).unwrap();
        let token = "ab".repeat(32);
        fs::write(
            dir.join("owner.header"),
            format!("Authorization: Bearer {token}\n"),
        )
        .unwrap();
        assert_eq!(
            owner_token(&home, &Url::parse(DEFAULT_SERVER).unwrap()),
            Some(token)
        );
        for url in [
            "http://localhost:9000",
            "http://127.0.0.1.evil:8787",
            "https://box.ts.net:8787",
        ] {
            assert!(owner_token(&home, &Url::parse(url).unwrap()).is_none());
        }
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn launcher_arguments_are_json_encoded() {
        let action = |arg| action(&resolve(arg).unwrap());
        let uri = "flesh-pair://v1/test";
        assert_eq!(action(uri), ("mesh/join", json!({"uri": uri})));
        let name = "project \"A\"";
        assert_eq!(
            action(name),
            (
                "projects/open",
                json!({"path": env::current_dir().unwrap().join(name)})
            )
        );
        assert_eq!(
            action("file:///tmp/project%20A"),
            ("projects/open", json!({"path": "/tmp/project A"}))
        );
    }
}

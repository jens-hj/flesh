//! Messages from the web app to the shell.
//!
//! WebKit exposes `messageHandlers.ipc` to every frame, so embedded content can
//! post messages too. Everything except `theme` needs a random nonce that is
//! only injected into the top frame.

use crate::{FILE_CHOOSER_SCHEMA, Result, Theme, same_origin, server};
use gtk4::{gio, prelude::*};
use serde_json::{Value, json};
use std::{cell::RefCell, fs::File, io::Read};
use url::Url;
use webkit6::{WebView, prelude::*};

const FOLDER_EVENT: &str = "flesh-folder-picked";

pub struct Nonce(String);

impl Nonce {
    pub fn generate() -> Result<Self> {
        let mut bytes = [0; 32];
        File::open("/dev/urandom")?.read_exact(&mut bytes)?;
        Ok(Self(bytes.iter().map(|b| format!("{b:02x}")).collect()))
    }

    fn matches(&self, other: &str) -> bool {
        self.0.len() == other.len()
            && self
                .0
                .bytes()
                .zip(other.bytes())
                .fold(0, |diff, (a, b)| diff | (a ^ b))
                == 0
    }

    /// Top-frame script. The origin check covers any page the policy lets through.
    fn script(&self, origin: &str) -> String {
        format!(
            "window.ipc = window.webkit.messageHandlers.ipc;
            if (location.origin === {}) Object.defineProperty(window, '__fleshIpcNonce', {{ value: '{}' }});",
            json!(origin),
            self.0
        )
    }
}

#[derive(Debug, PartialEq)]
enum Request {
    Theme(Theme),
    PickFolder { id: Value },
}

impl Request {
    fn parse(nonce: &Nonce, message: &str) -> Option<Self> {
        let data: Value = serde_json::from_str(message).ok()?;
        let kind = data.get("type")?.as_str()?;
        if kind == "theme" {
            return Theme::parse(&data).map(Self::Theme);
        }
        if !nonce.matches(data.get("nonce")?.as_str()?) {
            return None;
        }
        match kind {
            "pick_folder" => Some(Self::PickFolder {
                id: data.get("id").cloned().unwrap_or_default(),
            }),
            _ => None,
        }
    }
}

pub fn install(
    window: &gtk4::Window,
    view: &WebView,
    url: &Url,
    apply_theme: impl Fn(&WebView, Theme) + 'static,
) -> Result<()> {
    let manager = view
        .user_content_manager()
        .ok_or("Missing WebKit content manager")?;
    let nonce = Nonce::generate()?;
    // index.html sends JSON strings through the window.ipc API used by wry.
    manager.add_script(&webkit6::UserScript::new(
        &nonce.script(&url.origin().ascii_serialization()),
        webkit6::UserContentInjectedFrames::TopFrame,
        webkit6::UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
    let window = window.downgrade();
    let weak_view = view.downgrade();
    let url = url.clone();
    let picking = RefCell::new(None);
    manager.connect_script_message_received(Some("ipc"), move |_, value| {
        let (Some(window), Some(view)) = (window.upgrade(), weak_view.upgrade()) else {
            return;
        };
        if !value.is_string() {
            return;
        }
        match Request::parse(&nonce, &value.to_str()) {
            Some(Request::Theme(theme)) => apply_theme(&view, theme),
            Some(Request::PickFolder { id }) => pick_folder(&window, &view, &url, id, &picking),
            None => {}
        }
    });
    if !manager.register_script_message_handler("ipc", None) {
        return Err("Cannot register WebKit ipc handler".into());
    }
    Ok(())
}

fn pick_folder(
    window: &gtk4::Window,
    view: &WebView,
    url: &Url,
    id: Value,
    picking: &RefCell<Option<gio::Cancellable>>,
) {
    let origin = url.origin();
    if !view.uri().is_some_and(|uri| same_origin(&origin, &uri)) {
        return;
    }
    let origin = origin.ascii_serialization();
    // A path on this machine means nothing to a remote daemon.
    if !server::is_local(url) {
        return reply(view, &folder_event(&origin, &id, Err("remote_server")));
    }
    // Without its settings schema, GTK's file chooser aborts the whole process.
    if gio::SettingsSchemaSource::default()
        .and_then(|source| source.lookup(FILE_CHOOSER_SCHEMA, true))
        .is_none()
    {
        return reply(view, &folder_event(&origin, &id, Err("unavailable")));
    }
    // Replace an open dialog instead of refusing. GTK never finishes a request
    // that the desktop portal drops, and that must not block later ones.
    let cancellable = gio::Cancellable::new();
    if let Some(previous) = picking.replace(Some(cancellable.clone())) {
        previous.cancel();
    }
    let dialog = gtk4::FileDialog::builder()
        .title("Open project folder")
        .accept_label("Open")
        .modal(true)
        .build();
    let view = view.downgrade();
    dialog.select_folder(Some(window), Some(&cancellable), move |result| {
        let path = match result {
            Ok(folder) => folder
                .path()
                .and_then(|path| path.into_os_string().into_string().ok())
                .map(Some)
                .ok_or("invalid_path"),
            Err(err)
                if err.matches(gtk4::DialogError::Dismissed)
                    || err.matches(gtk4::DialogError::Cancelled) =>
            {
                Ok(None)
            }
            Err(err) => {
                eprintln!("Cannot open the folder picker: {err}");
                Err("failed")
            }
        };
        if let Some(view) = view.upgrade() {
            reply(&view, &folder_event(&origin, &id, path));
        }
    });
}

fn reply(view: &WebView, script: &str) {
    view.evaluate_javascript(script, None, None, gio::Cancellable::NONE, |_| {});
}

/// `Ok(None)` means that the user dismissed the dialog.
fn folder_event(
    origin: &str,
    id: &Value,
    path: std::result::Result<Option<String>, &str>,
) -> String {
    let detail = json!({
        "id": id,
        "path": path.as_ref().ok(),
        "cancelled": path == Ok(None),
        "error": path.as_ref().err(),
    });
    // The page can change while the dialog is open.
    format!(
        "if (location.origin === {}) window.dispatchEvent(new CustomEvent('{FOLDER_EVENT}', {{ detail: {detail} }}));",
        json!(origin)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nonces_are_random() {
        let (a, b) = (Nonce::generate().unwrap(), Nonce::generate().unwrap());
        assert_eq!(a.0.len(), 64);
        assert!(a.matches(&a.0));
        assert!(!a.matches(&b.0));
    }

    #[test]
    fn privileged_messages_need_the_nonce() {
        let nonce = Nonce::generate().unwrap();
        let parse = |data: Value| Request::parse(&nonce, &data.to_string());

        assert_eq!(
            parse(json!({"type": "pick_folder", "id": "a", "nonce": nonce.0})),
            Some(Request::PickFolder { id: json!("a") })
        );
        assert_eq!(
            parse(json!({"type": "pick_folder", "nonce": nonce.0})),
            Some(Request::PickFolder { id: Value::Null })
        );
        for wrong in [
            json!(""),
            json!(null),
            json!(1),
            json!(nonce.0[1..]),
            json!(format!("{}0", nonce.0)),
            json!("0".repeat(64)),
        ] {
            assert_eq!(parse(json!({"type": "pick_folder", "nonce": wrong})), None);
        }
        assert_eq!(parse(json!({"type": "pick_folder"})), None);
        assert_eq!(parse(json!({"type": "other", "nonce": nonce.0})), None);
    }

    #[test]
    fn theme_needs_no_nonce() {
        let nonce = Nonce::generate().unwrap();
        let theme = json!({"type": "theme", "light": true, "no_gore": false});
        assert_eq!(
            Request::parse(&nonce, &theme.to_string()),
            Some(Request::Theme(Theme {
                light: true,
                no_gore: false
            }))
        );
        assert_eq!(Request::parse(&nonce, "invalid"), None);
    }

    #[test]
    fn folder_events_encode_every_outcome() {
        let event = |path| folder_event("http://127.0.0.1:8787", &json!("a"), path);
        assert!(
            event(Ok(None)).contains(r#"{"cancelled":true,"error":null,"id":"a","path":null}"#)
        );
        assert!(
            event(Err("failed"))
                .contains(r#"{"cancelled":false,"error":"failed","id":"a","path":null}"#)
        );
        assert!(
            event(Ok(Some("/a\"'\n".into())))
                .contains(r#"{"cancelled":false,"error":null,"id":"a","path":"/a\"'\n"}"#)
        );
    }
}

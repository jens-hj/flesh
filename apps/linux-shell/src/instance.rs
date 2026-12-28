//! Single-instance identity and window activation.

use gtk4::{glib, prelude::*};
use std::env;
use url::Url;

const BUS_ID: &str = "sh.flesh.desktop";
const DEFAULT_ORIGIN: &str = "http://127.0.0.1:8787";

/// D-Bus name shared by every launch that targets the same server origin.
/// This is separate from the program name, which remains the Wayland app_id.
pub fn bus_id(url: &Url) -> String {
    let origin = url.origin().ascii_serialization();
    if origin == DEFAULT_ORIGIN {
        return BUS_ID.into();
    }
    let hash = glib::compute_checksum_for_string(glib::ChecksumType::Sha256, &origin)
        .expect("SHA-256 is always available");
    // Bus name elements cannot start with a digit.
    format!("{BUS_ID}.o{}", &hash[..16])
}

/// Focus token from the launcher. GTK never sees it when an existing
/// instance handles the launch, so it travels in the forwarded arguments.
pub fn startup_id() -> String {
    ["XDG_ACTIVATION_TOKEN", "DESKTOP_STARTUP_ID"]
        .into_iter()
        .find_map(|name| env::var(name).ok().filter(|id| !id.is_empty()))
        .unwrap_or_default()
}

pub fn present(window: &gtk4::Window, startup_id: Option<&str>) {
    if let Some(id) = startup_id.filter(|id| !id.is_empty()) {
        window.set_startup_id(id);
    }
    window.present();
}

#[cfg(test)]
mod tests {
    use super::*;
    use gtk4::gio;

    fn id(url: &str) -> String {
        bus_id(&Url::parse(url).unwrap())
    }

    #[test]
    fn bus_id_depends_only_on_the_origin() {
        assert_eq!(id("http://127.0.0.1:8787"), "sh.flesh.desktop");
        assert_eq!(id("http://127.0.0.1:8787/base/"), "sh.flesh.desktop");
        assert_eq!(id("https://box.ts.net"), id("https://box.ts.net:443/x"));

        let others = [
            "http://127.0.0.1:9000",
            "http://localhost:8787",
            "https://127.0.0.1:8787",
            "https://box.ts.net:8787",
        ]
        .map(id);
        for (index, other) in others.iter().enumerate() {
            assert!(other.starts_with("sh.flesh.desktop.o"));
            assert!(gio::Application::id_is_valid(other), "{other}");
            assert!(!others[..index].contains(other));
        }
        // Different releases must agree on the name.
        assert_eq!(others[0], "sh.flesh.desktop.o67d8ea34d836dea3");
    }
}

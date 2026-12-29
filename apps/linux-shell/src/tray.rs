//! Optional StatusNotifierItem tray icon (FLESH_TRAY=1).
//!
//! The window only hides on close while a tray host is really showing icons.
//! It comes back if that host goes away.

use crate::{ICON, Result, instance};
use gtk4::{gdk_pixbuf, gio, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
};
use webkit6::{WebView, prelude::*};

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const WATCHER_PATH: &str = "/StatusNotifierWatcher";
const ITEM: &str = "org.kde.StatusNotifierItem";
const ITEM_PATH: &str = "/StatusNotifierItem";
const MENU: &str = "com.canonical.dbusmenu";
const MENU_PATH: &str = "/StatusNotifierItem/Menu";
const ICON_SIZE: i32 = 64;
const MENU_ITEMS: [(i32, &str); 3] = [(1, "Open FLESH"), (3, "Reload"), (2, "Quit")];

const ITEM_XML: &str = r#"<node><interface name="org.kde.StatusNotifierItem">
<property name="Category" type="s" access="read"/>
<property name="Id" type="s" access="read"/>
<property name="Title" type="s" access="read"/>
<property name="Status" type="s" access="read"/>
<property name="IconName" type="s" access="read"/>
<property name="IconPixmap" type="a(iiay)" access="read"/>
<property name="ItemIsMenu" type="b" access="read"/>
<property name="Menu" type="o" access="read"/>
<method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
<method name="ProvideXdgActivationToken"><arg type="s" direction="in"/></method>
</interface></node>"#;

const MENU_XML: &str = r#"<node><interface name="com.canonical.dbusmenu">
<property name="Version" type="u" access="read"/>
<property name="TextDirection" type="s" access="read"/>
<property name="Status" type="s" access="read"/>
<property name="IconThemePath" type="as" access="read"/>
<method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
<arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
<method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/>
<arg type="a(ia{sv})" direction="out"/></method>
<method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
<method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
<method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
<method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
<method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
</interface></node>"#;

pub struct Tray {
    connection: gio::DBusConnection,
    app: gio::Application,
    window: glib::WeakRef<gtk4::Window>,
    view: glib::WeakRef<WebView>,
    /// The current watcher accepted this item.
    registered: Cell<bool>,
    activation_token: RefCell<Option<String>>,
    signals: RefCell<Option<gio::SignalSubscription>>,
}

impl Tray {
    pub fn new(
        app: &gio::Application,
        window: &gtk4::Window,
        view: &WebView,
        connection: gio::DBusConnection,
    ) -> Result<Rc<Self>> {
        let tray = Rc::new(Self {
            connection,
            app: app.clone(),
            window: window.downgrade(),
            view: view.downgrade(),
            registered: Cell::default(),
            activation_token: RefCell::default(),
            signals: RefCell::default(),
        });
        tray.export_item()?;
        tray.export_menu()?;

        let weak = Rc::downgrade(&tray);
        // The watcher outlives its hosts, for example when a panel restarts.
        tray.signals
            .replace(Some(tray.connection.subscribe_to_signal(
                Some(WATCHER),
                Some(WATCHER),
                Some("StatusNotifierHostUnregistered"),
                None,
                None,
                gio::DBusSignalFlags::NONE,
                move |_| {
                    if let Some(tray) = weak.upgrade()
                        && !tray.can_hide()
                    {
                        tray.rescue();
                    }
                },
            )));
        let appeared = Rc::downgrade(&tray);
        let vanished = Rc::downgrade(&tray);
        // Watch for the whole process lifetime.
        let _ = gio::bus_watch_name_on_connection(
            &tray.connection,
            WATCHER,
            gio::BusNameWatcherFlags::NONE,
            move |_, _, _| {
                if let Some(tray) = appeared.upgrade() {
                    tray.register();
                }
            },
            move |_, _| {
                if let Some(tray) = vanished.upgrade() {
                    tray.registered.set(false);
                    tray.rescue();
                }
            },
        );
        Ok(tray)
    }

    /// Ask the watcher on every close. No reply means no owner, so the window
    /// must not hide.
    pub fn can_hide(&self) -> bool {
        self.registered.get()
            && self
                .connection
                .call_sync(
                    Some(WATCHER),
                    WATCHER_PATH,
                    "org.freedesktop.DBus.Properties",
                    "Get",
                    Some(&(WATCHER, "IsStatusNotifierHostRegistered").to_variant()),
                    None,
                    gio::DBusCallFlags::NO_AUTO_START,
                    500,
                    gio::Cancellable::NONE,
                )
                .is_ok_and(|reply| host_registered(&reply))
    }

    fn register(self: &Rc<Self>) {
        let Some(name) = self.connection.unique_name() else {
            return;
        };
        let weak = Rc::downgrade(self);
        self.connection.call(
            Some(WATCHER),
            WATCHER_PATH,
            WATCHER,
            "RegisterStatusNotifierItem",
            Some(&(name.as_str(),).to_variant()),
            None,
            gio::DBusCallFlags::NO_AUTO_START,
            -1,
            gio::Cancellable::NONE,
            move |result| match (result, weak.upgrade()) {
                (Ok(_), Some(tray)) => tray.registered.set(true),
                (Err(err), _) => eprintln!("Cannot register the tray icon: {err}"),
                _ => {}
            },
        );
    }

    fn rescue(&self) {
        if let Some(window) = self.window.upgrade()
            && !window.is_visible()
        {
            window.present();
        }
    }

    fn open(&self) {
        if let Some(window) = self.window.upgrade() {
            instance::present(&window, self.activation_token.take().as_deref());
        }
    }

    fn menu_event(&self, id: i32, event: &str) {
        match (id, event) {
            (1, "clicked") => self.open(),
            (2, "clicked") => match self.view.upgrade() {
                Some(view) => crate::quit(&self.app, &view),
                None => self.app.quit(),
            },
            (3, "clicked") => {
                if let Some(view) = self.view.upgrade() {
                    view.reload_bypass_cache();
                }
            }
            _ => {}
        }
    }

    fn export_item(self: &Rc<Self>) -> Result<()> {
        let info = gio::DBusNodeInfo::for_xml(ITEM_XML)?
            .lookup_interface(ITEM)
            .ok_or("Invalid tray interface")?;
        let icon = icon_pixmap()?;
        let weak = Rc::downgrade(self);
        self.connection
            .register_object(ITEM_PATH, &info)
            .method_call(move |_, _, _, _, method, parameters, invocation| {
                if let Some(tray) = weak.upgrade() {
                    match method {
                        "Activate" => tray.open(),
                        "ProvideXdgActivationToken" => {
                            tray.activation_token
                                .replace(parameters.child_value(0).get());
                        }
                        _ => {}
                    }
                }
                invocation.return_value(None);
            })
            .property(move |_, _, _, _, property| match property {
                "Category" => "ApplicationStatus".to_variant(),
                "Id" => "flesh-desktop".to_variant(),
                "Title" => "FLESH".to_variant(),
                "Status" => "Active".to_variant(),
                "IconPixmap" => icon.clone(),
                "ItemIsMenu" => false.to_variant(),
                "Menu" => glib::variant::ObjectPath::try_from(MENU_PATH.to_owned())
                    .expect("constant path")
                    .to_variant(),
                _ => "".to_variant(), // IconName: hosts use the pixmap.
            })
            .build()?;
        Ok(())
    }

    fn export_menu(self: &Rc<Self>) -> Result<()> {
        let info = gio::DBusNodeInfo::for_xml(MENU_XML)?
            .lookup_interface(MENU)
            .ok_or("Invalid tray menu interface")?;
        let weak = Rc::downgrade(self);
        self.connection
            .register_object(MENU_PATH, &info)
            .method_call(move |_, _, _, _, method, parameters, invocation| {
                let reply = match method {
                    "GetLayout" => {
                        let root = parameters.child_value(0).get().unwrap_or_default();
                        Some((1u32, menu_layout(root)).to_variant())
                    }
                    "GetGroupProperties" => {
                        let ids: Vec<i32> = parameters.child_value(0).get().unwrap_or_default();
                        let items: Vec<_> = MENU_ITEMS
                            .iter()
                            .filter(|(id, _)| ids.is_empty() || ids.contains(id))
                            .map(|(id, label)| (*id, menu_properties(label)))
                            .collect();
                        Some((items,).to_variant())
                    }
                    "GetProperty" => {
                        let (id, name): (i32, String) = parameters.get().unwrap_or_default();
                        let value = MENU_ITEMS
                            .iter()
                            .find(|(item, _)| *item == id)
                            .and_then(|(_, label)| menu_properties(label).remove(name.as_str()))
                            .unwrap_or_else(|| "".to_variant());
                        Some((value,).to_variant())
                    }
                    "AboutToShow" => Some((false,).to_variant()),
                    "AboutToShowGroup" => Some((Vec::<i32>::new(), Vec::<i32>::new()).to_variant()),
                    "EventGroup" => Some((Vec::<i32>::new(),).to_variant()),
                    _ => None,
                };
                // Reply first: Quit ends the main loop.
                invocation.return_value(reply.as_ref());
                let Some(tray) = weak.upgrade() else {
                    return;
                };
                type Event = (i32, String, glib::Variant, u32);
                let events: Vec<Event> = match method {
                    "Event" => parameters.get().into_iter().collect(),
                    "EventGroup" => parameters.child_value(0).get().unwrap_or_default(),
                    _ => Vec::new(),
                };
                for (id, event, _, _) in events {
                    tray.menu_event(id, &event);
                }
            })
            .property(|_, _, _, _, property| match property {
                "Version" => 3u32.to_variant(),
                "TextDirection" => "ltr".to_variant(),
                "IconThemePath" => Vec::<String>::new().to_variant(),
                _ => "normal".to_variant(), // Status
            })
            .build()?;
        Ok(())
    }
}

type MenuProperties = HashMap<&'static str, glib::Variant>;

fn menu_properties(label: &str) -> MenuProperties {
    HashMap::from([("label", label.to_variant())])
}

fn menu_layout(root: i32) -> (i32, MenuProperties, Vec<glib::Variant>) {
    if let Some((id, label)) = MENU_ITEMS.iter().find(|(id, _)| *id == root) {
        return (*id, menu_properties(label), Vec::new());
    }
    let children = MENU_ITEMS
        .iter()
        .map(|(id, _)| menu_layout(*id).to_variant())
        .collect();
    let root = HashMap::from([("children-display", "submenu".to_variant())]);
    (0, root, children)
}

/// Unpack the `(v)` reply of Properties.Get.
fn host_registered(reply: &glib::Variant) -> bool {
    reply
        .try_child_value(0)
        .and_then(|value| value.as_variant())
        .and_then(|value| value.get())
        .unwrap_or(false)
}

/// Icons travel as `a(iiay)` in big-endian ARGB.
fn icon_pixmap() -> Result<glib::Variant> {
    let stream = gio::MemoryInputStream::from_bytes(&glib::Bytes::from_static(ICON));
    let icon = gdk_pixbuf::Pixbuf::from_stream_at_scale(
        &stream,
        ICON_SIZE,
        ICON_SIZE,
        true,
        gio::Cancellable::NONE,
    )?
    .add_alpha(false, 0, 0, 0)?;
    let (width, height) = (icon.width(), icon.height());
    let pixels = icon.read_pixel_bytes();
    let argb: Vec<u8> = pixels
        .chunks(icon.rowstride() as usize)
        .flat_map(|row| row[..width as usize * 4].as_chunks::<4>().0)
        .flat_map(|p| [p[3], p[0], p[1], p[2]])
        .collect();
    Ok(vec![(width, height, argb)].to_variant())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_registered_host_allows_hiding() {
        assert!(host_registered(&(true.to_variant(),).to_variant()));
        assert!(!host_registered(&(false.to_variant(),).to_variant()));
        assert!(!host_registered(&("true".to_variant(),).to_variant()));
        assert!(!host_registered(&().to_variant()));
    }

    #[test]
    fn exported_values_match_the_interfaces() {
        let icon = icon_pixmap().unwrap();
        assert_eq!(icon.type_().as_str(), "a(iiay)");
        let (width, height, argb): (i32, i32, Vec<u8>) = icon.child_value(0).get().unwrap();
        assert_eq!((width, height), (ICON_SIZE, ICON_SIZE));
        assert_eq!(argb.len(), (width * height * 4) as usize);

        let layout = menu_layout(0).to_variant();
        assert_eq!(layout.type_().as_str(), "(ia{sv}av)");
        assert_eq!(layout.child_value(2).n_children(), MENU_ITEMS.len());
        for (xml, name) in [(ITEM_XML, ITEM), (MENU_XML, MENU)] {
            let node = gio::DBusNodeInfo::for_xml(xml).unwrap();
            assert!(node.lookup_interface(name).is_some());
        }
    }
}

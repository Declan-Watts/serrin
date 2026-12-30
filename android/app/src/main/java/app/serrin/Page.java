package app.serrin;

/**
 * The scripts the app runs in Home Assistant's page. The page gets no way to call the app.
 * They avoid newer syntax, because a tablet that never updates its WebView couldn't even read them.
 */
final class Page {
    private static final String HASS = "const root=document.querySelector('home-assistant'),hass=root&&root.hass;";

    /** The card cancels this event when it had something to close. */
    static final String BACK = "!window.dispatchEvent(new CustomEvent('serrin-back',{cancelable:true}))";

    /** True once Home Assistant's own code runs. The empty element is already in the page it sends. */
    static final String STARTED = "!!(window.customElements&&customElements.get('home-assistant'))";

    /** True once the dashboard's modules differ from the ones this page loaded with. */
    static final String CHANGED = "!!(window.__serrinApp&&window.__serrinApp.changed)";

    /**
     * True for half an hour after someone typed or changed something, wherever they left it, so a reload can't lose a draft.
     * Also true without a connection, because the reload would fail.
     */
    static final String TYPING = "(()=>{" + HASS + "const app=window.__serrinApp;"
        + "return !!(hass&&hass.connected===false)||!!app&&performance.now()-app.typed<1800000})()";

    /**
     * Keeps Home Assistant's header hidden or shown, and compares its list of dashboard modules.
     * The frontend starts listening some time after the page has loaded, and Android cuts the connection of an
     * app that was left, so this asks until both have worked.
     */
    static String follow(boolean kiosk) {
        return "(()=>{const app=window.__serrinApp||(window.__serrinApp={});clearInterval(app.timer);let left=240,asked=false,known=false;"
            + "if(!app.note){app.note=()=>{app.typed=performance.now()};"
            + "addEventListener('input',app.note,true);addEventListener('serrin-input',app.note)}"
            + "const step=()=>{" + HASS
            + "if(!hass)return --left<=0;"
            + "if(!asked&&hass.connected!==false){asked=true;hass.callWS({type:'lovelace/resources'}).then(list=>{known=true;"
            + "const now=JSON.stringify(list.map(item=>item.url).sort());if(!app.first)app.first=now;app.changed=now!==app.first},()=>{asked=false})}"
            + "const show=enable=>window.dispatchEvent(new CustomEvent('hass-kiosk-mode',{detail:{enable}}));let shown=true;"
            + (kiosk
                ? "app.kiosk=true;if(!hass.kioskMode){shown=false;show(true)}"
                // Another part of Home Assistant may have turned it on, so only undo our own.
                : "if(app.kiosk&&hass.kioskMode){shown=false;show(false)}else app.kiosk=false;")
            + "return shown&&known||--left<=0};"
            + "if(!step())app.timer=setInterval(()=>{if(step())clearInterval(app.timer)},250)})()";
    }

    private Page() {}
}

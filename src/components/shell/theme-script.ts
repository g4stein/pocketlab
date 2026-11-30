/** Shared by the server layout (boot script) and the client theme hook. */
export const THEME_KEY = "pocketlab-theme";

/**
 * Runs in <head> before first paint (adapted from the Ferrow template): a saved
 * choice, else the system setting. React never renders data-theme itself, so
 * there is nothing to mismatch during hydration.
 */
export const THEME_BOOT_SCRIPT = `(function(){var t=null;try{t=localStorage.getItem("${THEME_KEY}")}catch(e){}if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.setAttribute("data-theme",t)})();`;

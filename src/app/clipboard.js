/** Copy text to the clipboard. Tries the desktop app's native clipboard first, then the browser API,
 *  then the old textarea trick (works when the page isn't "secure" or isn't focused). Returns true on success. */
export async function copyText(text) {
    try {
        if (window.huddle?.copyText && (await window.huddle.copyText(text))) return true;
    } catch {}
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {}
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

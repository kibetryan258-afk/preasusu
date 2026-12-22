// Catches likely slips in an email address ("gmial.com", "gmail.con") and offers the fix with one tap.
// It never changes what was typed by itself. Sending the form the first time with a likely slip shows the
// question instead; sending it again as typed goes through, because an unusual address can be right.
//   mailfix(input, after)   after: the element the note goes below (default: the input)
(function (root) {
  const POPULAR = ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "live.com"];
  // real addresses that look like slips of the ones above
  const REAL = new Set([...POPULAR, "ymail.com", "mail.com", "email.com", "gmx.com", "me.com", "mac.com", "msn.com", "aol.com", "proton.me", "protonmail.com", "googlemail.com", "rocketmail.com", "zoho.com", "live.co.uk", "yahoo.co.uk", "yahoo.co.ke", "hotmail.co.uk"]);
  const ENDS = { con: "com", cmo: "com", ocm: "com", comm: "com", cpm: "com", vom: "com", xom: "com", cim: "com", coom: "com" };
  // edit distance where swapping two neighbouring letters counts as one slip
  function slips(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }
  function suggest(email) {
    const m = /^([^\s@]+)@([^\s@]+)$/.exec(String(email || "").trim()); if (!m) return "";
    const dom = m[2].toLowerCase(); if (REAL.has(dom)) return "";
    if (/^gmail(\.|$)/.test(dom)) return m[1] + "@gmail.com";   // Gmail only has .com
    const best = POPULAR.map(p => [slips(dom, p), p]).sort((x, y) => x[0] - y[0])[0];
    if (best[0] === 1 || (best[0] === 2 && best[1].length >= 9)) return m[1] + "@" + best[1];
    const end = dom.split(".").pop();
    if (dom.includes(".") && ENDS[end]) return m[1] + "@" + dom.slice(0, -end.length) + ENDS[end];
    return "";
  }
  function mailfix(input, after) {
    if (!input) return;
    const note = document.createElement("div"); note.setAttribute("role", "status");
    note.style.cssText = "display:none;margin-top:8px;font-size:14px;line-height:1.45;text-align:left;color:#E7E2D9";
    (after || input).insertAdjacentElement("afterend", note);
    let asked = "";
    const hide = () => { note.style.display = "none"; note.textContent = ""; };
    function check() {
      const s = suggest(input.value); if (!s) { hide(); return ""; }
      note.textContent = "Did you mean ";
      const b = document.createElement("button"); b.type = "button"; b.textContent = s;
      b.style.cssText = "display:inline;width:auto;min-height:0;margin:0;padding:6px 0;background:none;border:0;box-shadow:none;color:#fff;font:inherit;font-weight:700;letter-spacing:0;text-transform:none;text-decoration:underline;text-decoration-color:#E5484D;text-underline-offset:3px;overflow-wrap:anywhere;cursor:pointer";
      b.setAttribute("aria-label", "Change my email to " + s);
      b.onclick = () => { input.value = s; hide(); input.dispatchEvent(new Event("input", { bubbles: true })); };
      note.append(b, "? Tap it to fix.");
      note.style.display = "block"; return s;
    }
    // a moment later, so the note doesn't push the Pay button away while it is being tapped
    input.addEventListener("change", () => setTimeout(() => { if (!note.textContent && input.value.trim() !== asked) check(); }, 300));
    input.addEventListener("input", () => { if (note.textContent) hide(); });
    if (input.form) input.form.addEventListener("submit", e => {
      const v = input.value.trim(); if (v === asked || !check()) return hide();
      asked = v; e.preventDefault(); e.stopImmediatePropagation();
      note.append(" If it's right as typed, press the button again.");
      note.scrollIntoView({ block: "center", behavior: "smooth" });
    }, true);
  }
  mailfix.suggest = suggest; root.mailfix = mailfix;
})(typeof window === "undefined" ? globalThis : window);

// Draws the admin crew tags and saves them as one PDF: 54 x 86 mm, nine to an A4 page, 600 dpi.
// The same design as .tag.admin on /act1/admin/tags/ (a change there belongs here too). No library: each tag is a JPEG placed on the page.
window.adminTagsPdf = async function (names) {
  const RED = "#E5484D", BONE = "#E7E2D9", GREY = "#8C95A6", W = 54, H = 86, K = 600 / 25.4;
  const FONT = '"Admin Tag Sans", "Helvetica Neue", Arial, sans-serif';
  try {
    const f = new FontFace("Admin Tag Sans", 'url("/act1/lib/fonts/archivo-latin-wdth-normal.woff2") format("woff2")', { weight: "100 900", stretch: "62% 125%" });
    document.fonts.add(await f.load());
  } catch { throw new Error("The tag's lettering didn't load. Check your connection and try again."); }

  const cv = document.createElement("canvas"); cv.width = Math.round(W * K); cv.height = Math.round(H * K);
  const g = cv.getContext("2d");
  const font = (size, weight, wide) => { g.font = `${weight} ${wide ? "expanded " : ""}${size}px ${FONT}`; };
  // Letter by letter, so the spacing is the same in every browser. x is the left, middle or right of the words.
  function spaced(text, x, y, gap, align) {
    const cs = [...text], w = cs.reduce((n, c) => n + g.measureText(c).width + gap, -gap);
    let at = align === "center" ? x - w / 2 : align === "right" ? x - w : x;
    g.textAlign = "left"; cs.forEach(c => { g.fillText(c, at, y); at += g.measureText(c).width + gap; });
  }
  const box = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  const fade = (x0, y0, x1, y1, ...stops) => { const l = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([at, c]) => l.addColorStop(at, c)); return l; };
  // Long names shrink, then go onto more lines.
  function nameLines(name) {
    const max = W - 9.6, wide = t => g.measureText(t).width;
    for (let s = 6.4; s >= 3; s -= .2) { font(s, 900, true); if (wide(name) <= max) return [s, [name]]; }
    for (let s = 3; ; s -= .2) {
      font(s, 900, true);
      const lines = [];
      name.split(" ").forEach(w => { const l = lines.length - 1; if (l >= 0 && wide(lines[l] + " " + w) <= max) lines[l] += " " + w; else lines.push(w); });
      if ((lines.every(l => wide(l) <= max) && lines.length * s <= 15) || s < 1) return [s, lines];
    }
  }
  function draw(name) {
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height); g.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
    g.save(); box(0, 0, W, H, 4); g.clip();
    g.fillStyle = fade(0, 0, 0, H, [0, "#232733"], [.45, "#1D2028"], [1, "#14161C"]); g.fillRect(0, 0, W, H);
    g.save(); g.translate(W / 2, H * .22); g.scale(W * .9, H * .38); const glow = g.createRadialGradient(0, 0, 0, 0, 0, 1); glow.addColorStop(0, "rgba(229,72,77,.22)"); glow.addColorStop(.7, "rgba(229,72,77,0)"); g.fillStyle = glow; g.fillRect(-1, -1, 2, 3); g.restore();
    g.restore();
    g.lineWidth = .22; g.strokeStyle = "#7c4249"; box(.11, .11, W - .22, H - .22, 3.9); g.stroke();
    g.strokeStyle = RED; box(W / 2 - 5, 2.9, 10, 1.9, .95); g.stroke();
    // the logo
    g.save(); g.shadowColor = "rgba(229,72,77,.45)"; g.shadowBlur = 3.6 * K; g.fillStyle = "#000"; g.beginPath(); g.arc(W / 2, 24.7, 13.5, 0, 7); g.fill(); g.restore();
    g.lineWidth = .2; g.beginPath(); g.arc(W / 2, 24.7, 13.4, 0, 7); g.stroke();
    g.save(); g.translate(W / 2, 24.7); g.scale(18.1 / 140, 18.1 / 140); g.translate(-120, -130);
    g.lineWidth = 5.2; g.lineCap = "round"; g.strokeStyle = fade(58, 0, 182, 0, [0, "#dfe8ff"], [.5, "#ffffff"], [1, "#ff9aa0"]);
    ["M62 69 C55 97 60 116 76 128 C87 137 97 143 106 152", "M178 69 C185 97 180 116 164 128 C153 137 143 143 134 152", "M86 140 C98 146 106 156 111 168 C115 178 118 184 120 189", "M154 140 C142 146 134 156 129 168 C125 178 122 184 120 189"].forEach(d => g.stroke(new Path2D(d)));
    g.fillStyle = "#fff"; g.fill(new Path2D("M120 74 C121.4 84.5 123.5 86.6 134 88 C123.5 89.4 121.4 91.5 120 102 C118.6 91.5 116.5 89.4 106 88 C116.5 86.6 118.6 84.5 120 74Z")); g.restore();
    // the words
    g.fillStyle = BONE; g.textBaseline = "alphabetic";
    font(3.3, 800, true); spaced("NOCTRA", W / 2, 43.7, .99, "center");
    const [size, lines] = nameLines(String(name).trim().replace(/\s+/g, " ").toUpperCase());
    font(size, 900, true); g.textAlign = "center"; lines.forEach((l, i) => g.fillText(l, W / 2, 54.7 + size * (.345 + i - (lines.length - 1) / 2)));
    g.fillStyle = fade(4.8, 0, W - 4.8, 0, [0, RED], [1, "rgba(229,72,77,.45)"]); g.fillRect(4.8, 65.7, W - 9.6, .3);
    g.fillStyle = BONE; font(3.9, 800, true); spaced("ACT ONE", 4.8, 71.3, .117);
    g.fillStyle = RED; font(1.7, 700); spaced("17 APRIL 2027", 4.8, 74.5, .374);
    g.fillStyle = GREY; font(1.3, 500); spaced("NAIROBI", W - 4.8, 70, .416, "right"); spaced("KENYA", W - 4.8, 72.3, .416, "right");
    g.fillStyle = BONE; font(1.9, 700); spaced("NOCTRA MANAGEMENT", W / 2, 81, .57, "center");
    return new Promise((ok, no) => cv.toBlob(b => b ? b.arrayBuffer().then(x => ok(new Uint8Array(x)), no) : no(new Error("This browser couldn't draw the tags. Try Chrome.")), "image/jpeg", .94));
  }

  const parts = [], at = []; let size = 0;
  const add = x => { const b = typeof x === "string" ? new TextEncoder().encode(x) : x; parts.push(b); size += b.length; };
  const obj = (n, head, body) => { at[n] = size; add(`${n} 0 obj\n${head}\n`); if (body) { add("stream\n"); add(body); add("\nendstream\n"); } add("endobj\n"); };
  const pt = mm => (mm * 72 / 25.4).toFixed(3), pages = Math.ceil(names.length / 9), pageNo = p => 3 + p * 2, imgNo = i => 3 + pages * 2 + i;
  add("%PDF-1.4\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, p) => pageNo(p) + " 0 R").join(" ")}] >>`);
  for (let p = 0; p < pages; p++) {
    const on = names.slice(p * 9, p * 9 + 9).map((_, k) => p * 9 + k);
    const put = new TextEncoder().encode(on.map((i, k) => `q ${pt(W)} 0 0 ${pt(H)} ${pt(20 + (k % 3) * (W + 4))} ${pt(297 - 15.5 - H - Math.floor(k / 3) * (H + 4))} cm /T${i} Do Q`).join("\n"));
    obj(pageNo(p), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(210)} ${pt(297)}] /Contents ${pageNo(p) + 1} 0 R /Resources << /XObject << ${on.map(i => `/T${i} ${imgNo(i)} 0 R`).join(" ")} >> >> >>`);
    obj(pageNo(p) + 1, `<< /Length ${put.length} >>`, put);
  }
  for (let i = 0; i < names.length; i++) {
    const jpg = await draw(names[i]);
    obj(imgNo(i), `<< /Type /XObject /Subtype /Image /Width ${cv.width} /Height ${cv.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>`, jpg);
  }
  const from = size, n = imgNo(names.length);
  add(`xref\n0 ${n}\n0000000000 65535 f \n` + at.slice(1).map(o => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${from}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
};

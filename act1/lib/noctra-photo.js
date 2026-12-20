// Puts a lineup photo on a NOCTRA background, in the admin's browser (nothing leaves the computer).
// It cuts the person out with MediaPipe's selfie segmenter (files in /act1/lib/mp/, Apache 2.0),
// then draws them on the night gradient with a red glow and a few stars. If the cut-out fails or
// finds no one, it gives the whole photo a NOCTRA colour wash instead.
// window.noctraPhoto(img, { cutout: true }) -> Promise<{ canvas, mode: "cutout" | "wash" }>
(function () {
  const W = 720, H = 960; // 3:4, the shape of the lineup cards
  const NIGHT = "#14161C", COAL = "#232733", RED = "229,72,77";
  let segP = null;

  function segmenter() {
    if (!segP) segP = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import("/act1/lib/mp/vision_bundle.mjs");
      const files = await FilesetResolver.forVisionTasks("/act1/lib/mp");
      return ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: "/act1/lib/mp/selfie_segmenter.tflite", delegate: "CPU" },
        runningMode: "IMAGE", outputConfidenceMasks: true, outputCategoryMask: false
      });
    })().catch(e => { segP = null; throw e; });
    return segP;
  }

  function canvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }

  // The NOCTRA backdrop: night gradient, a red glow where the head goes, a scatter of small stars.
  function backdrop(ctx, glowX, glowY) {
    const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, COAL); g.addColorStop(.55, "#1A1D25"); g.addColorStop(1, NIGHT);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const r = ctx.createRadialGradient(glowX, glowY, 0, glowX, glowY, W * .75);
    r.addColorStop(0, `rgba(${RED},.55)`); r.addColorStop(.45, `rgba(${RED},.16)`); r.addColorStop(1, `rgba(${RED},0)`);
    ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647; // same stars every time
    for (let i = 0; i < 70; i++) {
      const x = rnd() * W, y = rnd() * H * .7, a = .15 + rnd() * .55, rad = .6 + rnd() * 1.4;
      ctx.fillStyle = `rgba(231,226,217,${a})`; ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    }
    star(ctx, W * .14, H * .09, 13, `rgba(${RED},.95)`); // top left: the card puts its own star top right
    star(ctx, W * .8, H * .24, 7, "rgba(231,226,217,.6)");
  }
  function star(ctx, x, y, r, fill) { // the four-point NOCTRA star
    ctx.save(); ctx.translate(x, y); ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(r * .12, -r * .12, r, 0); ctx.quadraticCurveTo(r * .12, r * .12, 0, r);
    ctx.quadraticCurveTo(-r * .12, r * .12, -r, 0); ctx.quadraticCurveTo(-r * .12, -r * .12, 0, -r); ctx.fill(); ctx.restore();
  }

  async function cutout(src) {
    const seg = await segmenter();
    const res = seg.segment(src);
    const masks = res.confidenceMasks || [];
    // One mask = person confidence; two = [background, person].
    const m = masks.length > 1 ? masks[1] : masks[0];
    if (!m) throw new Error("no mask");
    const conf = m.getAsFloat32Array(), mw = m.width, mh = m.height;
    const md = canvas(mw, mh), mx = md.getContext("2d"), id = mx.createImageData(mw, mh);
    let n = 0, x0 = mw, y0 = mh, x1 = 0, y1 = 0;
    for (let i = 0; i < conf.length; i++) {
      const v = conf[i], a = Math.max(0, Math.min(1, (v - .35) / .3)); // soft edge between 35% and 65%
      id.data[i * 4 + 3] = a * 255;
      if (v > .5) { n++; const x = i % mw, y = (i / mw) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    masks.forEach(k => k.close && k.close());
    if (n < conf.length * .03) throw new Error("no person found");
    mx.putImageData(id, 0, 0);
    // Person on a transparent layer, at the photo's size.
    const sw = src.width, sh = src.height, person = canvas(sw, sh), px = person.getContext("2d");
    px.drawImage(src, 0, 0);
    px.globalCompositeOperation = "destination-in"; px.filter = "blur(1px)"; px.drawImage(md, 0, 0, sw, sh);
    // Fit: the person's box fills most of the card height, standing on the bottom edge.
    const bx = x0 / mw * sw, by = y0 / mh * sh, bw = (x1 - x0 + 1) / mw * sw, bh = (y1 - y0 + 1) / mh * sh;
    let k = Math.min((H * .84) / bh, (W * 1.15) / bw); // a little side crop is fine; faces read bigger
    const touchesBottom = y1 >= mh - 3;
    const dx = W / 2 - (bx + bw / 2) * k, dy = touchesBottom ? H - (by + bh) * k : H * .1 - by * k;
    const out = canvas(W, H), o = out.getContext("2d");
    backdrop(o, W / 2, Math.max(H * .12, dy + by * k + bh * k * .18));
    // Red rim light: the silhouette, blurred, behind the person.
    o.save(); o.filter = "blur(26px)"; o.globalAlpha = .7;
    const rim = canvas(sw, sh), rx = rim.getContext("2d"); rx.drawImage(md, 0, 0, sw, sh);
    rx.globalCompositeOperation = "source-in"; rx.fillStyle = `rgb(${RED})`; rx.fillRect(0, 0, sw, sh);
    o.drawImage(rim, dx, dy, sw * k, sh * k); o.restore();
    o.save(); o.filter = "contrast(1.08) saturate(.9)"; o.drawImage(person, dx, dy, sw * k, sh * k); o.restore();
    // Fade the feet into the night so the name under it stays readable.
    const f = o.createLinearGradient(0, H * .78, 0, H); f.addColorStop(0, "rgba(20,22,28,0)"); f.addColorStop(1, "rgba(20,22,28,.85)");
    o.fillStyle = f; o.fillRect(0, H * .78, W, H * .22);
    return out;
  }

  function wash(src) {
    const out = canvas(W, H), o = out.getContext("2d");
    const k = Math.max(W / src.width, H / src.height), w = src.width * k, h = src.height * k;
    o.fillStyle = NIGHT; o.fillRect(0, 0, W, H);
    o.filter = "grayscale(1) contrast(1.25) brightness(.8)"; o.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); o.filter = "none";
    o.globalCompositeOperation = "multiply";
    const g = o.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "#B9B4AB"); g.addColorStop(.55, "#6E7686"); g.addColorStop(1, "#24110f");
    o.fillStyle = g; o.fillRect(0, 0, W, H);
    o.globalCompositeOperation = "screen";
    const r = o.createRadialGradient(W / 2, H * .25, 0, W / 2, H * .25, W * .8);
    r.addColorStop(0, `rgba(${RED},.35)`); r.addColorStop(1, `rgba(${RED},0)`); o.fillStyle = r; o.fillRect(0, 0, W, H);
    o.globalCompositeOperation = "source-over";
    star(o, W * .14, H * .08, 12, `rgba(${RED},.95)`);
    return out;
  }

  window.noctraPhoto = async function (img, opts) {
    const k = Math.min(1, 900 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const src = canvas(Math.round((img.naturalWidth || img.width) * k), Math.round((img.naturalHeight || img.height) * k));
    src.getContext("2d").drawImage(img, 0, 0, src.width, src.height);
    if (opts && opts.cutout === false) return { canvas: wash(src), mode: "wash" };
    try { return { canvas: await cutout(src), mode: "cutout" }; }
    catch (e) { console.warn("Background cut-out didn't work, using the colour wash:", e && e.message); return { canvas: wash(src), mode: "wash" }; }
  };
  window.noctraPhotoWarm = () => segmenter().catch(() => {}); // start loading the cut-out files early
})();

// Playwright Electron helper. Only attach to a dedicated, hidden test window.
// Capture the whole compositor surface. Clipped CDP screenshots can resize
// that surface for a frame on macOS even when the DOM never resizes.
export async function observeCrewWindow(windowHandle) {
  const monitor = await windowHandle.evaluateHandle((win) => {
    if (win.isVisible()) throw Error("A hidden test window is required");
    const contents = win.webContents;
    const sizes = new Set();
    let frames = 0, darkest = Infinity, brightest = -Infinity, minAlpha = 255;
    contents.beginFrameSubscription(false, (image) => {
      const { width, height } = image.getSize();
      sizes.add(width + "x" + height);
      const pixels = image.resize({ width: 24, height: 16, quality: "good" }).toBitmap();
      let color = 0, alpha = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        color += pixels[i] + pixels[i + 1] + pixels[i + 2];
        alpha += pixels[i + 3];
      }
      const mean = Math.round(color * 40 / (3 * pixels.length)) / 10;
      darkest = Math.min(darkest, mean);
      brightest = Math.max(brightest, mean);
      minAlpha = Math.min(minAlpha, Math.round(alpha * 4 / pixels.length));
      frames++;
    });
    contents.invalidate();
    return {
      async sample() {
        if (win.isVisible()) throw Error("Window is no longer hidden");
        await contents.capturePage(undefined, { stayHidden: true });
      },
      stop() {
        contents.endFrameSubscription();
        return { frames, sizes: [...sizes], darkest, brightest, minAlpha };
      },
    };
  });
  return {
    sample: () => monitor.evaluate((probe) => probe.sample()),
    async stop() {
      try { return await monitor.evaluate((probe) => probe.stop()); }
      finally { await monitor.dispose(); }
    },
  };
}

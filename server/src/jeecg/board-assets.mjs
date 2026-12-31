import express from "express";
import { staticUiCompression } from "../middleware/static-ui-compression.ts";

export function boardAssets(root) {
  const router = express.Router();
  const versioned = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css)$/;
  router.get(
    versioned,
    staticUiCompression(),
    express.static(root, {
      index: false,
      redirect: false,
      dotfiles: "deny",
      setHeaders(res) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      },
    }),
  );
  router.use(express.static(root, { index: false, dotfiles: "deny" }));
  router.use("/assets", (_req, res) => res.status(404).end());
  return router;
}

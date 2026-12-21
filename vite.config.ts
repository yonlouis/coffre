/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import pkg from "./package.json" with { type: "json" };

/**
 * Politique de sécurité du contenu (CSP), ajoutée seulement au build
 * (le serveur de dev de Vite injecte des scripts qu'elle bloquerait).
 * - rien ne se charge depuis un autre site ;
 * - 'wasm-unsafe-eval' est nécessaire pour Argon2 (WebAssembly) ;
 * - connect-src : seules l'API Google Drive et la vérification des fuites
 *   (Have I Been Pwned, qui ne reçoit que 5 caractères d'empreinte) sont joignables.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' https://www.googleapis.com https://api.pwnedpasswords.com",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const csp = (): Plugin => ({
  name: "coffre-csp",
  apply: "build",
  transformIndexHtml: (html) =>
    html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}">`),
});

export default defineConfig({
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(pkg.version) }, // chemins relatifs : marche sur GitHub Pages quel que soit le nom du dépôt
  resolve: {
    alias: {
      // kdbxweb prévoit ces modules pour Node.js ; dans le navigateur on utilise
      // WebCrypto et DOMParser natifs, donc on les remplace par des modules vides.
      crypto: "/src/shims/empty.ts",
      "@xmldom/xmldom": "/src/shims/empty.ts",
    },
  },
  build: { target: "es2022", sourcemap: false },
  plugins: [
    csp(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["icons/*.png", "icons/*.svg"],
      manifest: {
        name: "Coffre",
        short_name: "Coffre",
        description: "Gestionnaire de mots de passe compatible KeePass",
        lang: "fr",
        start_url: "./",
        scope: "./",
        display: "standalone",
        background_color: "#fffafc",
        theme_color: "#fffafc",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,png,svg,webmanifest}"],
        navigateFallback: "index.html",
        // Le service worker ne met en cache QUE l'appli elle-même, jamais tes bases.
        runtimeCaching: [],
      },
    }),
  ],
  test: {
    environment: "node",
    // En test (Node.js), kdbxweb utilise les vrais modules crypto et xmldom.
    alias: { crypto: "node:crypto" },
  },
});

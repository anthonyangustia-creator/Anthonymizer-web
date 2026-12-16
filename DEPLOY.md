# Hosting

The built site is plain static files (about 38 MB: the app, the 10 MB PDF engine, and the 25 MB name-finding model). Every file is under Cloudflare Pages' 25 MiB per-file limit, so the model lives in the same place as the app. Nothing runs on a server.

## Cloudflare, from Git (recommended)

Cloudflare's dashboard now offers Create application > From Git repository (Workers with static assets); `wrangler.jsonc` in this repo tells it to serve `dist/`. Choose this repo, build command `npm run build`, deploy command `npx wrangler deploy` (the default), and keep the project name `anthonymizer-web` (it must match the name in `wrangler.jsonc`). The older Pages steps below work the same way if the Pages option is still offered.

## Cloudflare Pages (older route)

1. Create a free Cloudflare account and open Workers & Pages, then Create, Pages, Connect to Git. Pick this repository.
2. Build settings: framework preset None, build command `npm run build`, build output directory `dist`, environment variable `NODE_VERSION` = `22`.
3. Save and deploy. The address looks like `https://<name>.pages.dev`. A custom domain can be added later under Custom domains.
4. `public/_headers` is copied into the site and sets the security headers and caching. The page's own Content-Security-Policy (in the HTML) allows connections to its own address only.

Check after deploying: open the site, open the browser's Network tab, load a file and confirm that nothing is requested outside your own address, and that the model files (`/models/*`) are fetched once and come from the browser cache on the next visit.

## Other static hosts

GitHub Pages, Netlify and Vercel also work with the same build. GitHub Pages serves from a sub-path, so set `base` in `vite.config.ts` and `VITE_MODEL_BASE` accordingly.

## Licence note

mupdf.js (the PDF engine) is AGPL-3.0. If this app is offered to users over a network, they must be able to get its complete source code: the simple route is a public repository plus a visible link to it. See THIRD_PARTY_NOTICES.md.

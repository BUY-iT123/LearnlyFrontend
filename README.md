# Learnly

React + Create React App + Tailwind CSS 3 client for the 390px phone layout in the handoff. Design values are in `src/tokens.css`; screens are React components in `src/App.jsx` and use Tailwind utility classes.

## Run locally

```sh
npm install
npm start
```

Create a production build with `npm run build`.

## Backend connection

The client calls the API routes documented in [API.md](./API.md). It does not include a mock catalog, mock account, fake payment, or local purchase unlock. A book becomes available only after the API reports the Paystack webhook-confirmed purchase and releases the protected download. The API and Android WebView wrapper are not included in this folder yet; the client cannot complete sign-up, payment, downloads, or reading until those services are provided.

In production, host this client on Cloudflare Pages and serve the API over HTTPS. Configure the Android WebView with the `MyBooksApp` user-agent marker, `FLAG_SECURE`, and the same website origin as described in the handoff.

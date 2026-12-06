# Learnly API contract

All responses use JSON. Authenticated calls use an HttpOnly session cookie. The server owns identity, purchases, PIN attempts, and book access. Never treat a browser payment redirect as proof of payment.

| Method and path | Purpose |
|---|---|
| `POST /api/auth/signup` | Validate and create account; return `{ user }`. |
| `POST /api/auth/login` | Authenticate, replace the account's previous phone session, return `{ user, has_pin }`. |
| `GET /api/auth/session` | Return `{ user, has_pin }` for the current session; reject revoked sessions. |
| `GET /api/books` | Require student session; return published book cards with authenticated cover URLs. |
| `GET /api/books/:id/cover` | Require student session; return the cover image only. |
| `GET /api/books/:id/pdf` | Require student session and a confirmed purchase; send the original PDF as a private attachment for saving in Downloads. |
| `GET /api/purchases` | Return only confirmed purchases and their book metadata. |
| `POST /api/payments/initialize` | Accept `{ book_id }`; create a pending Paystack transaction and return `{ purchase_id, authorization_url }`. |
| `GET /api/payments/:reference` | Return status derived from the server's verified Paystack webhook record, plus book metadata. |
| `POST /api/books/:id/download` | Require a confirmed purchase and Learnly Android app user-agent. Currently unavailable until encrypted R2 page storage is configured. |
| `PUT /api/pin` | Store the account's one hashed 4-digit PIN. |
| `POST /api/pin/verify` | Verify PIN and book authorization; count failed attempts and enforce the 15-minute lock. |
| `GET /api/config/support` | Return configured support destination `{ url }`. |
| `GET /api/books/:id/pages` | Require app user-agent, valid session, paid book, and completed PIN step. Currently unavailable until encrypted R2 page storage is configured. |
| `POST /api/admin/auth/login` | Authenticate only the separately configured admin account; create an admin-only session. |
| `POST /api/admin/auth/logout` | Revoke the admin session. |
| `GET /api/admin/session` | Return the admin session only when the session role is `admin`; reject all student sessions. |
| `GET /api/admin/books` | Require admin session; return uploaded books and authenticated admin cover URLs. |
| `GET /api/admin/books/:id/cover` | Require admin session; return the cover image only. |
| `POST /api/admin/books` | Require admin session; accept multipart `title`, `author`, `description`, `price_naira`, `cover`, and `book_pdf`; validate, privately store original PDF/cover/page images, then publish. |
| `GET /api/admin/buys` | Return purchases newest first, with student name/phone, book title, amount paid, and purchase date. |

Every `/api/admin/*` endpoint must apply server-side admin authentication before reading or changing data. Keep admin credentials separate from student accounts; a student session must receive HTTP `403` on every admin route. Store session cookies as `HttpOnly`, `Secure`, and `SameSite` and revoke them on logout. Return HTTP `401` for unauthenticated or revoked sessions, `403` for role/app-only/purchase restrictions, and `429` while PIN attempts are locked. The payment status endpoint must only report `paid` after validating Paystack's webhook signature and reference server-side.

`POST /api/admin/books` stores the original PDF, cover, and converted PNG pages outside the static/public folders; a book is inserted as published only after every page converts successfully. The original PDF is not in a public folder or available through a public link. `GET /api/books/:id/pdf` sends it only to a signed-in student with a confirmed purchase, as a normal PDF attachment. A normal PDF saved in Downloads can be opened offline and can also be copied or shared by the device owner; the website cannot enforce PIN or copy protection once the file has been downloaded. The storage adapter uses private relative keys so it can be replaced with Cloudflare R2 later. Student and admin cover endpoints require the matching session. Passwords and PINs must be hashed. Read the support destination from server configuration (`SUPPORT_CONTACT_URL`) and return it through `/api/config/support`; never hard-code it in the client.

The backend is in the sibling `Learnly_Backend` folder and uses MongoDB Atlas. Set `REACT_APP_API_URL` in Cloudflare Pages to the Render service origin. Secrets and support URL belong in Render configuration, never in this static client. In production, the backend stores book files, page images, and covers in MongoDB GridFS. The frontend must use the authenticated API URLs returned in book metadata (including `cover_url`), never backend storage keys or local file paths. The encrypted page-image reader endpoints remain unavailable; this flow delivers the purchased original PDF as a normal download.

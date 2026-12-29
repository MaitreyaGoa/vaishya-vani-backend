# Vaishya Vani Parivar

Website: https://www.vaishyavaniparivar.com

- `index.html` is the whole website. `admin.html` is the admin panel. GitHub Pages serves both.
- `server.js`, `routes/`, `lib/`, `middleware/`, `config/` are the API, which runs on Render.
- `migrations/` holds the database changes, run in Neon's SQL Editor.

## Go live, in this order

1. **Google Client ID.** In https://console.cloud.google.com create a project. Set up the OAuth consent screen (External, app name, support email), then press Publish app. Under Credentials create an OAuth client ID of type *Web application*. Add these Authorised JavaScript origins: `https://www.vaishyavaniparivar.com` and `https://vaishyavaniparivar.com`. Copy the Client ID. The client secret is not needed.
2. **Database.** In Neon's SQL Editor, paste and run `migrations/008_google_login_and_approvals.sql`. It deletes nothing and is safe to run twice.
3. **Render > Environment.** Add `GOOGLE_CLIENT_ID` (from step 1) and `ADMIN_EMAILS` (your own Google email; separate several with commas). Keep the existing DB, JWT and Cloudinary values.
4. **Code.** Put the new files on the `main` branch. Render and GitHub Pages update by themselves. Render's build command must be `npm install`.
5. **Check.** Open `/admin.html`, sign in with the admin Google account, then register one test member and approve it.
6. **Before inviting people**, run `migrations/optional/delete_sample_data.sql` in Neon to delete the `[SAMPLE]` entries.

After step 5, `ADMIN_SETUP_KEY` can be removed from Render. The old password login no longer exists.

## Who can see what

| | Visitor | Waiting for approval | Approved member | Taluka Admin | Master Admin |
|---|---|---|---|---|---|
| Home, About, business names | yes | yes | yes | yes | yes |
| Own form and matrimony form | | yes | yes | yes | yes |
| Matches, matrimony, business, community | | | yes | yes | yes |
| Approve or reject | | | | own area | all |
| Edit anything, delete, publish, donation pledges | | | | | yes |

Family contact and exact birth details open only after an interest is accepted.

## Horoscope matching

`lib/horoscope.js` finds the Moon's sidereal position (Lahiri) from birth date and time, read as Indian Standard Time, then scores the eight kootas out of 36. Vashya and Yoni tables differ slightly between traditions, so other websites can differ by a point or two. Dosha cancellations are not applied.

## Parked: paid membership

`routes/payments.js` (Razorpay) is kept but switched off. `PAYMENTS_ENABLED=true` turns its routes on; the step where approval sends a payment link still has to be built.

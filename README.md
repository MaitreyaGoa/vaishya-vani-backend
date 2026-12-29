# Vaishya Vani Parivar

Website: https://www.vaishyavaniparivar.com

- `index.html` is the whole website. `admin.html` is the admin panel. GitHub Pages serves both.
- `server.js`, `routes/`, `lib/`, `middleware/`, `config/` are the API, which runs on Render.
- `words.json` holds the Marathi and Konkani words. Each entry is `"English": ["Marathi", "Konkani"]`. Change a word there and it changes on the site.
- `manifest.json`, `sw.js` and the `icon-*.png` files make the site installable and show phone alerts.
- `migrations/` holds the database changes, run in Neon's SQL Editor.

## Go live, in this order

1. **Google Client ID.** In https://console.cloud.google.com create a project. Set up the OAuth consent screen (External, app name, support email), then press Publish app. Under Credentials create an OAuth client ID of type *Web application*. Add these Authorised JavaScript origins: `https://www.vaishyavaniparivar.com` and `https://vaishyavaniparivar.com`. Copy the Client ID. The client secret is not needed.
2. **Database.** In Neon's SQL Editor, paste and run `migrations/008_google_login_and_approvals.sql`. Then run `migrations/009_engagement_and_community.sql`. Neither deletes any member data, and both are safe to run twice.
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

Family contact, chat, kundali and exact birth details open only after an interest is accepted. With "blur" on, only a blurred copy of the photo is sent before that.

Members can post jobs, offers, stories, notices, toppers and mentors. These wait in Approvals. Events, news, scholarships, festivals and the rest are published by the Master Admin.

## Horoscope matching

`lib/horoscope.js` finds the Moon's sidereal position (Lahiri) from birth date and time, read as Indian Standard Time, then scores the eight kootas out of 36. Vashya and Yoni tables differ slightly between traditions, so other websites can differ by a point or two. Dosha cancellations are not applied.

## Alerts and the weekly summary

Phone alerts need no set-up. The keys are made by themselves and kept in the database. Every Saturday and Sunday from 9 am, `lib/jobs.js` sends members a summary of new matches, businesses and offers. It is started by `.github/workflows/daily.yml` and also by normal visits, and it never sends twice in a weekend. On iPhone, alerts work only after the site is added to the Home Screen.

**Weekly email (optional).** Render's free plan blocks normal email, so the site uses Brevo's web service (free for 300 emails a day).
1. Make an account at brevo.com and verify a sender address.
2. In Render > Environment add `BREVO_API_KEY` and `EMAIL_FROM` (the verified address).
Until both are there, no email is sent and the email switch stays hidden.

## Events

In Admin > Publish > Events, tick "Members can register". Each family gets a QR pass. Scan it with a phone that is signed in to the admin panel, or type the code. For a bride and groom meet, tick that box too, then use Registrations > Print booklet.

## Festival dates

Dates for 2027 are filled in. Panchangs can differ by a day, so check them with your temple. Edit them in Admin > Publish > Festivals, and add the next year's there.

## Parked: paid membership

`routes/payments.js` (Razorpay) is kept but switched off. `PAYMENTS_ENABLED=true` turns its routes on; the step where approval sends a payment link still has to be built.

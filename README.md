# CampusCast

Student weather: current conditions, hourly school-day advice, a commute page with a map, and voice search.
It is an Android Studio project (Kotlin WebView) whose web app lives in `app/src/main/assets/`. The same web
app also runs in any browser and installs as a PWA (it works offline).

## Run it

**In a browser** (needs a secure page for the service worker and the microphone: `https://` or `localhost`):

```
cd app/src/main/assets
python -m http.server 8080      # then open http://localhost:8080
```

**As the Android app:** open the project in Android Studio and press Run.

**On the web:** every push to `main` is published to GitHub Pages (HTTPS) by `.github/workflows/pages.yml`.
Expected address: `https://tokfu.github.io/Campus_Cast/`

## The map key (kept out of the repository)

The commute map uses CARTO tiles, which need a free key (https://www.carto.com/basemaps/apikey/).
The key is **not** in the source code.

* On your computer: copy `app/src/main/assets/config.example.js` to `app/src/main/assets/config.local.js`
  and paste the key into it. `config.local.js` is listed in `.gitignore`, so it is never committed.
  Without it the map still works, but CARTO draws an "API KEY REQUIRED" watermark.
* On GitHub Pages: add a repository secret named `CARTO_KEY`
  (Settings > Secrets and variables > Actions). The workflow writes it into the published build only.

A browser has to send the key inside every tile address, so it can never be fully secret. Use the
restrictions in the CARTO dashboard and replace the key if it leaks.

## Deploying to GitHub Pages (one time)

1. Push the code to `main`.
2. Repository **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. Repository **Settings > Secrets and variables > Actions > New repository secret**: `CARTO_KEY`.
4. Open the **Actions** tab, run (or re-run) *Deploy to GitHub Pages*. The address appears in the run summary.
   GitHub Pages serves the site over HTTPS (keep *Enforce HTTPS* ticked in Settings > Pages).

## Security and privacy

* **HTTPS only.** The web app talks only to `https://` services. A Content Security Policy (in `index.html`)
  limits scripts to the app's own files and connections to the five services it uses; the Android app
  blocks cleartext traffic and mixed content.
* **No secrets in the repository.** The map key lives in git-ignored `config.local.js` / a repository secret.
* **Permissions when needed.** The microphone is requested only when the person taps the microphone button;
  location only when they tap *Use my current location*. Both explain why, and a "no" leaves typing working.
* **Little data.** No account, analytics or cookies. Location is rounded to ~100 m and its place name is not
  stored. *About > Privacy & data > Clear saved data* removes everything kept on the device.
* **Safe input and output.** Search boxes are length-limited, and text from outside services is always escaped
  or inserted as plain text.

See the *About* page in the app for the user-facing version.

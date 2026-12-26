# CarbonTrack

CarbonTrack is a small, self-contained carbon footprint dashboard built with Node.js and SQLite.

## Run

1. Install Node.js 18 or newer and SQLite's command-line tool.
2. If `sqlite3` is not on PATH, set `SQLITE_BIN` to its full path. This project also detects the SQLite installation used in its original Windows workspace.
3. Run `npm start` and open `http://localhost:3000`.
4. Create an account from the login page.

The SQLite database (`carbontrack.sqlite`) is created beside `server.js`. Passwords are stored as salted scrypt hashes. Sessions are stored as hashes in SQLite and use an HttpOnly cookie with a seven-day expiry, so users remain signed in through a server restart. Password recovery requires an email delivery service, which is not configured here, so the page explains that limitation.

## Container deployment

The project includes a Dockerfile with the SQLite command-line binary installed. For a host with persistent volumes, mount a volume at `/data` and set `DATABASE_PATH=/data/carbontrack.sqlite`. Set the service health-check path to `/healthz`. Keep the volume attached to the same service across deployments so account and emission data remains available.

## Railway deployment

1. Create a Railway project from the GitHub repository.
2. Add a persistent volume mounted at `/data`.
3. Set `DATABASE_PATH=/data/carbontrack.sqlite`.
4. Generate a public domain and verify `/healthz`.

## Render deployment

1. Open Render and choose **New > Blueprint**.
2. Connect the GitHub repository `krishnabiradar45/carbonfootprint`.
3. Render will use `render.yaml` to create the web service.
4. Use the free plan for testing. For account and emission data to survive restarts, upgrade to a paid plan and mount a persistent disk at `/data`.
5. Verify the generated URL and `/healthz` endpoint.

## Appliance electricity estimates

The component calculator stores the appliance name, rated watts, hours used per day, number of days, device count, calculated kWh, and the factor used with every entry. It calculates:

`kWh = watts / 1000 × hours per day × days × device count`

`kg CO₂ = kWh × grid factor (kg CO₂/kWh)`

The latest India grid factor included here is **0.675 kg CO₂/kWh** for FY 2025–26. It is recorded in SQLite with its period, source name, and source link from the Central Electricity Authority (CEA) CO₂ Baseline Database Version 22.0. Appliance wattages in the picker are typical estimates because no universal official appliance wattage database exists; edit the watts field to match the rating label on the actual device. For devices with cycling loads, such as refrigerators and air conditioners, use measured average power or energy-meter data for the closest estimate.

## Personalized recommendations

The recommendations page ranks suggestions from the signed-in user's own history. Component suggestions use the most recent watts, hours, days, quantity, and saved grid factor; the result is an illustrative usage scenario. Non-electric entries use a clearly labelled 10% planning scenario. The recommendation engine runs locally in the backend and does not send footprint records to an external AI service.

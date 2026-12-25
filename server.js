const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto');
const scryptAsync = (...args) => new Promise((resolve, reject) => scrypt(...args, (err, key) => err ? reject(err) : resolve(key)));

const PORT = Number(process.env.PORT || 3000);
const DB = process.env.DATABASE_PATH || path.join(__dirname, 'carbontrack.sqlite');
const localSqlite = 'C:\\Users\\HP\\OneDrive\\Desktop\\sqllite\\sqlite3.exe';
const SQLITE = process.env.SQLITE_BIN || (process.platform === 'win32' && fs.existsSync(localSqlite) ? localSqlite : 'sqlite3');
const TTL = 7 * 24 * 60 * 60 * 1000;
const publicDir = path.join(__dirname, 'public');
const GRID_FACTOR = 0.675;
const GRID_FACTOR_YEAR = 'FY 2025-26';
const GRID_FACTOR_VERSION = 'CEA CO2 Baseline Database v22.0';
const GRID_FACTOR_SOURCE = 'https://cea.nic.in/api/cdm-report-version/view-pdf/en/82';
const COMPONENTS = [
  ['fan', 'Ceiling fan', 60], ['led_bulb', 'LED bulb', 9], ['television', 'Television', 100],
  ['laptop', 'Laptop', 65], ['desktop', 'Desktop computer', 200], ['air_conditioner', 'Air conditioner', 1500],
  ['refrigerator', 'Refrigerator', 150], ['washing_machine', 'Washing machine', 500],
  ['water_heater', 'Water heater / geyser', 2000], ['microwave', 'Microwave oven', 1200],
  ['electric_cooker', 'Electric cooker', 1000], ['router', 'Wi-Fi router', 10]
];
let sqliteProcess;
let sqliteCurrent = null;
const sqliteQueue = [];
let sqliteFailure = null;

function startSqlite() {
  if (sqliteProcess) return;
  sqliteProcess = spawn(SQLITE, ['-json', DB], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const stdout = readline.createInterface({ input: sqliteProcess.stdout });
  stdout.on('line', line => {
    if (!sqliteCurrent) return;
    if (line === sqliteCurrent.marker) {
      const text = sqliteCurrent.lines.join('\n').trim();
      const errorText = sqliteCurrent.error.trim();
      const pending = sqliteCurrent;
      sqliteCurrent = null;
      if (errorText) pending.reject(new Error(errorText));
      else {
        try { pending.resolve(text ? JSON.parse(text) : []); }
        catch (err) { pending.reject(new Error(`SQLite returned invalid JSON: ${err.message}`)); }
      }
      runNextSql();
    } else sqliteCurrent.lines.push(line);
  });
  readline.createInterface({ input: sqliteProcess.stderr }).on('line', line => {
    if (sqliteCurrent) sqliteCurrent.error += `${line}\n`;
    else console.error('SQLite:', line);
  });
  sqliteProcess.on('error', err => failSqlite(err));
  sqliteProcess.on('exit', (code, signal) => {
    if (!sqliteFailure && code !== 0) failSqlite(new Error(`SQLite exited (${code ?? signal})`));
    sqliteProcess = null;
  });
}
function failSqlite(err) {
  sqliteFailure = err;
  if (sqliteCurrent) { sqliteCurrent.reject(err); sqliteCurrent = null; }
  while (sqliteQueue.length) sqliteQueue.shift().reject(err);
}
function runNextSql() {
  if (sqliteCurrent || !sqliteQueue.length || sqliteFailure) return;
  sqliteCurrent = sqliteQueue.shift();
  try { sqliteProcess.stdin.write(`${sqliteCurrent.statement}\n.print ${sqliteCurrent.marker}\n`); }
  catch (err) { failSqlite(err); }
}
function sql(statement) {
  if (sqliteFailure) return Promise.reject(sqliteFailure);
  startSqlite();
  return new Promise((resolve, reject) => {
    sqliteQueue.push({ statement, marker: `__CT_${randomBytes(12).toString('hex')}__`, lines: [], error: '', resolve, reject });
    runNextSql();
  });
}
const esc = value => String(value).replaceAll("'", "''");
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(body)); };
async function body(req) {
  let data = ''; for await (const chunk of req) { data += chunk; if (data.length > 20000) throw new Error('Request too large'); }
  return data ? JSON.parse(data) : {};
}
function sessionHash(token) { return createHash('sha256').update(token).digest('hex'); }
async function currentUser(req) {
  const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('ct_session='))?.slice(11);
  if (!token) return null;
  const rows = await sql(`SELECT users.id,users.name,users.email FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash='${sessionHash(token)}' AND sessions.expires_at>${Date.now()} LIMIT 1;`);
  if (!rows[0]) { await sql(`DELETE FROM sessions WHERE token_hash='${sessionHash(token)}';`); return null; }
  await sql(`UPDATE sessions SET expires_at=${Date.now() + TTL} WHERE token_hash='${sessionHash(token)}';`);
  return rows[0];
}
function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email); }
async function init() {
  await sql(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS emissions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, category TEXT NOT NULL, amount REAL NOT NULL, note TEXT NOT NULL DEFAULT '', recorded_at TEXT NOT NULL DEFAULT CURRENT_DATE);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS component_catalog (component_key TEXT PRIMARY KEY, name TEXT NOT NULL, typical_watts REAL NOT NULL, category TEXT NOT NULL DEFAULT 'Home energy');
    CREATE TABLE IF NOT EXISTS electricity_factors (factor_key TEXT PRIMARY KEY, kg_co2_per_kwh REAL NOT NULL, period TEXT NOT NULL, source_name TEXT NOT NULL, source_url TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_emissions_user_date ON emissions(user_id,recorded_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);`);
  const existing = await sql('PRAGMA table_info(emissions);');
  const columns = new Set(existing.map(c => c.name));
  const migrations = [
    ['component_name', 'TEXT'], ['watts', 'REAL'], ['hours_per_day', 'REAL'], ['days_used', 'INTEGER'],
    ['quantity', 'INTEGER'], ['energy_kwh', 'REAL'], ['factor_kg_per_kwh', 'REAL'], ['factor_source', 'TEXT']
  ];
  for (const [name, type] of migrations) if (!columns.has(name)) await sql(`ALTER TABLE emissions ADD COLUMN ${name} ${type};`);
  const seedComponents = COMPONENTS.map(([key, name, watts]) => `('${key}','${esc(name)}',${watts})`).join(',');
  await sql(`INSERT OR IGNORE INTO component_catalog(component_key,name,typical_watts) VALUES${seedComponents};`);
  await sql(`INSERT OR IGNORE INTO electricity_factors(factor_key,kg_co2_per_kwh,period,source_name,source_url) VALUES('india-2025-26',${GRID_FACTOR},'${GRID_FACTOR_YEAR}','${GRID_FACTOR_VERSION}','${GRID_FACTOR_SOURCE}');`);
  await sql(`DELETE FROM sessions WHERE expires_at <= ${Date.now()};`);
}
async function api(req, res, pathname) {
  try {
    if (req.method === 'POST' && pathname === '/api/signup') {
      const { name, email, password } = await body(req); const cleanEmail = String(email || '').trim().toLowerCase();
      if (!String(name || '').trim() || !validEmail(cleanEmail) || String(password || '').length < 8) return json(res, 400, { error: 'Enter your name, a valid email, and a password with at least 8 characters.' });
      const salt = randomBytes(16).toString('hex'); const hash = (await scryptAsync(password, salt, 64)).toString('hex');
      try { await sql(`INSERT INTO users(name,email,password_hash) VALUES('${esc(String(name).trim())}','${esc(cleanEmail)}','${salt}:${hash}');`); }
      catch { return json(res, 409, { error: 'An account with this email already exists.' }); }
      const rows = await sql(`SELECT id,name,email FROM users WHERE email='${esc(cleanEmail)}';`); const token = randomBytes(32).toString('hex');
      await sql(`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES('${sessionHash(token)}',${rows[0].id},${Date.now() + TTL});`); return json(res, 201, { user: rows[0] }, { 'Set-Cookie': `ct_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL / 1000}` });
    }
    if (req.method === 'POST' && pathname === '/api/login') {
      const { email, password } = await body(req); const cleanEmail = String(email || '').trim().toLowerCase();
      if (!validEmail(cleanEmail) || !String(password || '')) return json(res, 400, { error: 'Enter a valid email and password.' });
      const rows = await sql(`SELECT id,name,email,password_hash FROM users WHERE email='${esc(cleanEmail)}' LIMIT 1;`); const user = rows[0];
      let ok = false; if (user) { const [salt, expected] = user.password_hash.split(':'); const actual = await scryptAsync(password, salt, 64); ok = timingSafeEqual(actual, Buffer.from(expected, 'hex')); }
      if (!ok) return json(res, 401, { error: 'Email or password is incorrect. Please try again.' });
      delete user.password_hash; const token = randomBytes(32).toString('hex'); await sql(`INSERT INTO sessions(token_hash,user_id,expires_at) VALUES('${sessionHash(token)}',${user.id},${Date.now() + TTL});`);
      return json(res, 200, { user }, { 'Set-Cookie': `ct_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${TTL / 1000}` });
    }
    if (req.method === 'POST' && pathname === '/api/logout') {
      const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('ct_session='))?.slice(11); if (token) await sql(`DELETE FROM sessions WHERE token_hash='${sessionHash(token)}';`);
      return json(res, 200, { ok: true }, { 'Set-Cookie': 'ct_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
    }
    const user = await currentUser(req);
    if (req.method === 'GET' && pathname === '/api/me') return user ? json(res, 200, { user }) : json(res, 401, { error: 'Not signed in' });
    if (!user) return json(res, 401, { error: 'Please sign in to continue.' });
    if (req.method === 'GET' && pathname === '/api/catalog') {
      const components = await sql('SELECT component_key,name,typical_watts,category FROM component_catalog ORDER BY name;');
      const factors = await sql("SELECT kg_co2_per_kwh,period,source_name,source_url FROM electricity_factors WHERE factor_key='india-2025-26' LIMIT 1;");
      return json(res, 200, { components, electricityFactor: factors[0] });
    }
    if (req.method === 'GET' && pathname === '/api/emissions') return json(res, 200, { emissions: await sql(`SELECT id,category,amount,note,recorded_at,component_name,watts,hours_per_day,days_used,quantity,energy_kwh,factor_kg_per_kwh,factor_source FROM emissions WHERE user_id=${user.id} ORDER BY recorded_at DESC,id DESC;`) });
    if (req.method === 'POST' && pathname === '/api/emissions') {
      const input = await body(req); const date = input.recorded_at && /^\d{4}-\d{2}-\d{2}$/.test(input.recorded_at) ? input.recorded_at : new Date().toISOString().slice(0, 10);
      if (input.componentKey) {
        const watts = Number(input.watts), hours = Number(input.hoursPerDay), days = Number(input.daysUsed), quantity = Number(input.quantity || 1);
        const catalog = await sql('SELECT component_key,name,typical_watts FROM component_catalog;');
        const selected = catalog.find(c => c.component_key === input.componentKey);
        const customName = String(input.componentName || '').trim().slice(0, 80);
        const componentName = input.componentKey === 'custom' ? customName : selected?.name;
        if (!componentName || !Number.isFinite(watts) || watts <= 0 || watts > 100000 || !Number.isFinite(hours) || hours <= 0 || hours > 24 || !Number.isInteger(days) || days < 1 || days > 366 || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
          return json(res, 400, { error: 'Enter a component, power above 0 W, daily use from 0 to 24 hours, 1–366 days, and 1–100 devices.' });
        }
        if (input.componentKey !== 'custom' && !selected) return json(res, 400, { error: 'Choose a component from the list.' });
        const factors = await sql("SELECT kg_co2_per_kwh,period,source_name,source_url FROM electricity_factors WHERE factor_key='india-2025-26' LIMIT 1;");
        const factor = factors[0].kg_co2_per_kwh;
        const energy = (watts / 1000) * hours * days * quantity;
        const co2 = Number((energy * factor).toFixed(4));
        const source = `${factors[0].source_name}; ${factors[0].period}`;
        const note = String(input.note || '').slice(0, 200);
        await sql(`INSERT INTO emissions(user_id,category,amount,note,recorded_at,component_name,watts,hours_per_day,days_used,quantity,energy_kwh,factor_kg_per_kwh,factor_source)
          VALUES(${user.id},'Home energy',${co2},'${esc(note)}','${date}','${esc(componentName)}',${watts},${hours},${days},${quantity},${energy},${factor},'${esc(source)}');`);
        return json(res, 201, { ok: true, calculation: { energyKwh: energy, factorKgPerKwh: factor, co2Kg: co2, formula: 'watts ÷ 1000 × hours/day × days × quantity × kg CO₂/kWh' } });
      }
      const { category, amount, note } = input; const n = Number(amount); const cats = ['Transport', 'Home energy', 'Food', 'Shopping', 'Other'];
      if (!cats.includes(category) || !Number.isFinite(n) || n <= 0 || n > 1000000) return json(res, 400, { error: 'Choose a category and enter an amount greater than zero.' });
      await sql(`INSERT INTO emissions(user_id,category,amount,note,recorded_at) VALUES(${user.id},'${esc(category)}',${n},'${esc(String(note || '').slice(0,200))}','${date}');`); return json(res, 201, { ok: true });
    }
    if (req.method === 'DELETE' && /^\/api\/emissions\/\d+$/.test(pathname)) { await sql(`DELETE FROM emissions WHERE id=${Number(pathname.split('/').pop())} AND user_id=${user.id};`); return json(res, 200, { ok: true }); }
    return json(res, 404, { error: 'Not found' });
  } catch (e) { console.error(e); return json(res, 500, { error: 'Something went wrong. Please try again.' }); }
}
const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  if (req.method === 'GET' && pathname === '/healthz') {
    try { await sql('SELECT 1 AS ok;'); return json(res, 200, { status: 'ok' }); }
    catch { return json(res, 503, { status: 'unavailable' }); }
  }
  if (pathname.startsWith('/api/')) return api(req, res, pathname);
  const requested = pathname === '/' ? 'index.html' : pathname.slice(1); const target = path.resolve(publicDir, requested);
  if (!target.startsWith(publicDir + path.sep) && target !== path.join(publicDir, 'index.html')) { res.writeHead(403); return res.end(); }
  fs.readFile(target, (err, content) => { if (err) { res.writeHead(404); return res.end('Not found'); } const type = target.endsWith('.css') ? 'text/css' : target.endsWith('.js') ? 'text/javascript' : 'text/html'; res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }); res.end(content); });
});
function shutdown() {
  if (sqliteProcess && !sqliteProcess.killed) { sqliteProcess.stdin.end('.quit\n'); }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
init().then(() => server.listen(PORT, () => console.log(`CarbonTrack running at http://localhost:${PORT}`))).catch(err => { console.error('Could not initialize SQLite:', err.message); process.exit(1); });

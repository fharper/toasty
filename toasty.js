#!/usr/bin/env node
// Set Mysa thermostats from the terminal through the official Mysa Consumer API.
// https://consumer-api.mysa.cloud/v1/reference
// The sign-in is kept in the login keychain, under the service name toasty.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';

const AUTH_BASE = 'https://mysa-backend.mysa.cloud';
const API_BASE = 'https://consumer-api.mysa.cloud';
const REDIRECT_URI = 'http://127.0.0.1:8765/callback';
const SCOPE = 'consumer-api/devices.read consumer-api/devices.control';
const KEYCHAIN_SERVICE = 'toasty';
const SELF = 'toasty';
const TIMEOUT_MS = 15_000;
const SIGN_IN_TIMEOUT_MS = 300_000;

const USAGE = `Usage:
  toasty login                 sign in to Mysa in the browser (again every 30 days)
  toasty                       list thermostats
  toasty set <temp> [name]     set the heat setpoint, in °C
  toasty help                  show this help (also --help, -h)
  toasty --version             show the version`;

function version() {
    return JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')).version;
}

function fail(message) {
    console.error(message);
    process.exit(1);
}

// Names come from the Mysa account; keep terminal escapes out of the output.
function clean(value) {
    return String(value).replace(/\p{Cc}/gu, '?');
}

function fold(value) {
    return String(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function readSecret(account) {
    const result = spawnSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'], { encoding: 'utf8', timeout: TIMEOUT_MS });
    if (result.status === 44) return undefined;
    if (result.status !== 0) fail(`Couldn't read the ${account} from the Keychain.`);
    return result.stdout.replace(/\n$/, '');
}

function saveSecret(account, value) {
    if (!/^[\w.~+/=-]+$/.test(value)) fail(`Mysa sent a ${account} this script can't store safely.`);
    // On stdin, not as an argument, so the value never shows in the process list.
    const line = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${value}\n`;
    // security -i reads 4095 bytes a line and runs the rest of a longer one as separate commands.
    if (Buffer.byteLength(line) > 4000) fail(`Mysa sent a ${account} too long to save in the Keychain. Nothing saved.`);
    const result = spawnSync('security', ['-i'], { input: line, encoding: 'utf8', timeout: TIMEOUT_MS });
    if (result.status !== 0 || readSecret(account) !== value) fail(`Couldn't save the ${account} in the Keychain.`);
}

async function errorCode(response) {
    const body = await response.json().catch(() => null);
    return String(body?.error ?? '').replace(/[^\w.-]/g, '?');
}

async function tokenRequest(form) {
    const response = await fetch(`${AUTH_BASE}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return { response, body: response.ok ? await response.json() : null };
}

async function api(method, path, accessToken, body) {
    const response = await fetch(`${API_BASE}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (response.status === 401) fail(`Mysa refused the sign-in. Run: ${SELF} login`);
    if (response.status === 429) fail(`Hit the Mysa rate limit. Try again in ${response.headers.get('Retry-After') ?? 60} s.`);
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const detail = [data.error, data.reason, data.error_description].filter(Boolean).map(clean).join(', ');
        fail(`${method} ${path} failed: HTTP ${response.status} ${detail}`);
    }
    return response;
}

function waitForRedirect(expectedState) {
    const redirect = new URL(REDIRECT_URI);
    return new Promise((resolve, reject) => {
        const server = createServer((request, response) => {
            const url = new URL(request.url ?? '/', redirect.origin);
            const reply = (status, text) => response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
            const state = Buffer.from(url.searchParams.get('state') ?? '');
            const expected = Buffer.from(expectedState);
            if (url.pathname !== redirect.pathname) {
                reply(404, 'Not found.');
            } else if (state.length !== expected.length || !timingSafeEqual(state, expected)) {
                reply(400, 'Unexpected request.');
            } else {
                reply(200, 'Sign-in received. You can close this tab; the terminal says if it worked.');
                clearTimeout(timer);
                server.close();
                resolve(url.searchParams);
            }
        });
        const timer = setTimeout(() => {
            server.close();
            reject(new Error('Timed out after 5 minutes waiting for the Mysa sign-in.'));
        }, SIGN_IN_TIMEOUT_MS);
        server.on('error', (error) => {
            clearTimeout(timer);
            reject(error.code === 'EADDRINUSE' ? new Error('Port 8765 is in use. Close what uses it and run login again.') : error);
        });
        server.listen(Number(redirect.port), '127.0.0.1');
    });
}

async function login() {
    let clientId = readSecret('client-id');
    if (!clientId) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        clientId = (await rl.question('Mysa client ID (from developers.mysa.cloud): ')).trim();
        rl.close();
        if (!clientId) fail('No client ID entered.');
        saveSecret('client-id', clientId);
    }

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(16).toString('base64url');
    const query = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        scope: SCOPE,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256'
    });
    const url = `${AUTH_BASE}/oauth/authorize?${query}`;
    const redirected = waitForRedirect(state);
    console.log(`Opening the Mysa sign-in in your browser. If it doesn't open:\n\n${url}\n`);
    execFile('open', [url], () => {});

    const params = await redirected.catch((error) => fail(error.message));
    if (params.has('error')) fail(`Sign-in failed: ${clean(params.get('error'))}`);
    if (params.has('iss') && params.get('iss') !== AUTH_BASE) fail('Sign-in answered by an unexpected server. Nothing saved.');
    const code = params.get('code');
    if (!code) fail('The sign-in came back without a code.');

    const { response, body } = await tokenRequest({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier
    });
    if (!response.ok) fail(`Sign-in failed at the token step: HTTP ${response.status} ${await errorCode(response)}`);
    if (!body?.refresh_token) fail('Mysa sent no refresh token. Nothing saved.');
    saveSecret('refresh-token', body.refresh_token);
    console.log(`Signed in. Saved in your login keychain as ${KEYCHAIN_SERVICE}.`);
}

async function accessToken() {
    const clientId = readSecret('client-id');
    const refreshToken = readSecret('refresh-token');
    if (!clientId || !refreshToken) fail(`Not signed in to Mysa. Run: ${SELF} login`);
    const { response, body } = await tokenRequest({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken
    });
    if (response.status === 400 || response.status === 401) {
        fail(`Mysa sign-in expired (${await errorCode(response)}). Mysa asks again every 30 days. Run: ${SELF} login`);
    }
    if (!response.ok) fail(`Token refresh failed: HTTP ${response.status} ${await errorCode(response)}`);
    if (!body?.access_token) fail('Mysa sent no access token.');
    return body.access_token;
}

async function devices(token) {
    const all = [];
    let offset = 0;
    do {
        const page = await (await api('GET', `/v1/devices?limit=100&offset=${offset}`, token)).json();
        all.push(...(page.devices ?? []));
        offset = page.nextOffset;
    } while (offset !== undefined && offset !== null);
    return all;
}

function label(device) {
    return clean(device.name || device.id);
}

function pick(all, name) {
    if (all.length === 0) fail('No thermostats on this Mysa account.');
    const names = all.map(label).join(', ');
    if (!name) {
        if (all.length === 1) return all[0];
        fail(`Several thermostats; add a name: ${names}`);
    }
    const wanted = fold(name);
    const exact = all.filter((d) => fold(d.name ?? '') === wanted);
    if (exact.length === 1) return exact[0];
    const partial = all.filter((d) => fold(d.name ?? '').includes(wanted));
    if (exact.length === 0 && partial.length === 1) return partial[0];
    const matches = (exact.length ? exact : partial).map(label).join(', ');
    fail(matches ? `"${clean(name)}" matches several: ${matches}` : `No thermostat named "${clean(name)}". Names: ${names}`);
}

function describe(state) {
    if (!state || state.error) return 'state unavailable';
    const parts = [];
    if (typeof state.currentTemperature === 'number') parts.push(`${state.currentTemperature}°C`);
    if (state.mode) parts.push(state.mode);
    if (state.mode === 'heat' && typeof state.setpoints?.heat === 'number') parts.push(`set to ${state.setpoints.heat}°C`);
    if (state.connected === false) parts.push('offline');
    return parts.join(', ');
}

async function list() {
    const token = await accessToken();
    const all = await devices(token);
    if (all.length === 0) return console.log('No thermostats on this Mysa account.');
    const states = {};
    for (let i = 0; i < all.length; i += 100) {
        const ids = all.slice(i, i + 100).map((d) => d.id);
        Object.assign(states, await (await api('POST', '/v1/state/batch', token, { deviceIds: ids })).json());
    }
    const width = Math.max(...all.map((d) => label(d).length));
    for (const device of all) console.log(`${label(device).padEnd(width)}  ${describe(states[device.id])}`);
}

async function set(rawTemp, name) {
    const temp = Number(rawTemp?.replace(',', '.'));
    if (!rawTemp || !Number.isFinite(temp)) fail(`Give a temperature in °C, like: ${SELF} set 21`);
    const token = await accessToken();
    const device = pick(await devices(token), name);
    const id = encodeURIComponent(device.id);

    const caps = await (await api('GET', `/v1/capabilities/${id}`, token)).json();
    const heat = caps.climate?.heat?.setpoint;
    if (!caps.published || !heat?.userControllable) fail(`${label(device)} doesn't accept a heat setpoint through the API.`);
    const value = heat.values.find((v) => Math.abs(v - temp) < 1e-6);
    if (value === undefined) {
        const step = heat.values.length > 1 ? `, in steps of ${Math.round((heat.values[1] - heat.values[0]) * 100) / 100}` : '';
        fail(`${label(device)} accepts ${heat.values[0]} to ${heat.values.at(-1)}°C${step}. Not ${clean(rawTemp)}.`);
    }

    const response = await api('PUT', `/v1/state/${id}/setpoints/heat`, token, { setpoint: value });
    if (response.headers.get('Mysa-Device-Connected') === 'false') {
        return console.log(`${label(device)} looks offline. Mysa saved ${value}°C and the thermostat applies it when it reconnects.`);
    }

    for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const state = await (await api('GET', `/v1/state/${id}`, token)).json();
        if (state.mode === 'heat' && state.setpoints?.heat === value) return console.log(`${label(device)}: ${describe(state)}`);
    }
    console.log(`Mysa accepted ${value}°C for ${label(device)}, but the thermostat hasn't confirmed it after 10 s. Check with: ${SELF}`);
}

const [command, ...rest] = process.argv.slice(2);
try {
    if (command === 'login') await login();
    else if (command === undefined || command === 'list') await list();
    else if (command === 'set') await set(rest[0], rest.slice(1).join(' '));
    else if (['help', '--help', '-h'].includes(command)) console.log(USAGE);
    else if (command === '--version') console.log(`${SELF} ${version()}`);
    else fail(USAGE);
} catch (error) {
    fail(error.name === 'TimeoutError' ? 'Mysa didn\'t answer within 15 s.' : `Error: ${clean(error.message)}`);
}

import fs from 'node:fs';
import path from 'node:path';

const STATE_FILE = path.resolve('state.json');
const SUPABASE_URL = process.env.AURA_SUPABASE_URL || 'https://dplmkxrmtbtaietzzxqn.supabase.co';
const SUPABASE_KEY = process.env.AURA_SUPABASE_KEY || '';
const CLOUD_URL = process.env.AURA_CLOUD_URL || 'https://app.tryaura.dev';
const CLIENT_VERSION = process.env.AURA_CLIENT_VERSION || '1.2.5';
const DISCORD_WEBHOOK = process.env.DISCORD_WEBHOOK || '';
const SEND_TEST = process.env.SEND_TEST === 'true' || process.argv.includes('--test');

const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) aura-client/${CLIENT_VERSION} Chrome/136.0.7103.177 Electron/36.9.5 Safari/537.36`;

function loadAccounts() {
  const list = [];
  if (process.env.AURA_ACCOUNTS) {
    const parsed = JSON.parse(process.env.AURA_ACCOUNTS);
    if (Array.isArray(parsed)) {
      for (const a of parsed) {
        if (a?.email && a?.password) list.push({ email: a.email, password: a.password });
      }
    }
  }
  if (process.env.AURA_EMAIL && process.env.AURA_PASSWORD) {
    list.push({ email: process.env.AURA_EMAIL, password: process.env.AURA_PASSWORD });
  }
  return list;
}

async function loginSupabase(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'User-Agent': UA,
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token || !data.user?.id) {
    throw new Error(`Supabase login HTTP ${res.status}: ${data.error_description || data.msg || 'unknown'}`);
  }
  return { token: data.access_token, sub: data.user.id };
}

async function fetchPlanFeatures(token, sub) {
  const url = `${CLOUD_URL}/api/users/${sub}/planFeatures?clientVersion=${encodeURIComponent(CLIENT_VERSION)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': UA,
      Authorization: `Bearer ${token}`,
      'X-User-ID': sub,
      Accept: '*/*',
      Origin: 'http://localhost:41200',
      Referer: 'http://localhost:41200/',
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    throw new Error(`planFeatures HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchCatalogWithFallback(accounts) {
  const errors = [];
  for (let i = 0; i < accounts.length; i++) {
    try {
      const { token, sub } = await loginSupabase(accounts[i].email, accounts[i].password);
      const pf = await fetchPlanFeatures(token, sub);
      if (!Array.isArray(pf.modelCatalog)) {
        throw new Error('modelCatalog missing in response');
      }
      return {
        accountIndex: i,
        modelCatalog: pf.modelCatalog.map((m) => ({
          key: m.key,
          displayName: m.displayName || m.key,
          costMultiplier: m.costMultiplier ?? null,
          contextWindow: m.contextWindow ?? null,
          adaptiveThinking: Boolean(m.adaptiveThinking),
        })),
        planFeatures: pf.planFeatures && typeof pf.planFeatures === 'object' ? pf.planFeatures : {},
      };
    } catch (err) {
      errors.push(`account[${i}]: ${err.message}`);
    }
  }
  throw new Error(`All accounts failed: ${errors.join(' | ')}`);
}

async function sendDiscord(payload) {
  if (!DISCORD_WEBHOOK) throw new Error('DISCORD_WEBHOOK is not set');
  const res = await fetch(DISCORD_WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Discord webhook HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
}

function fmtModel(m) {
  const parts = [`**${m.displayName}** (\`${m.key}\`)`];
  if (m.costMultiplier != null) parts.push(`${m.costMultiplier}x`);
  if (m.contextWindow != null) parts.push(`${Math.round(m.contextWindow / 1000)}k ctx`);
  return parts.join(' · ');
}

function isTarget56(m) {
  const s = `${m.key || ''} ${m.displayName || ''}`.toLowerCase();
  return s.includes('5.6') || s.includes('5-6');
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return null;
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

async function main() {
  if (!SUPABASE_KEY) throw new Error('AURA_SUPABASE_KEY is not set');
  const accounts = loadAccounts();
  if (accounts.length === 0) throw new Error('No Aura accounts configured (AURA_ACCOUNTS)');

  const prev = loadState();
  const curr = await fetchCatalogWithFallback(accounts);

  const prevModels = new Map((prev?.modelCatalog || []).map((m) => [m.key, m]));
  const currModels = new Map(curr.modelCatalog.map((m) => [m.key, m]));

  const added = curr.modelCatalog.filter((m) => !prevModels.has(m.key));
  const removed = (prev?.modelCatalog || []).filter((m) => !currModels.has(m.key));

  const prevFeat = prev?.planFeatures || {};
  const currFeat = curr.planFeatures || {};
  const featKeys = new Set([...Object.keys(prevFeat), ...Object.keys(currFeat)]);
  const featChanges = [];
  for (const k of [...featKeys].sort()) {
    if (prevFeat[k] !== currFeat[k]) {
      featChanges.push({ key: k, from: prevFeat[k], to: currFeat[k] });
    }
  }

  const nowIso = new Date().toISOString();
  console.log(`[${nowIso}] Checked via account[${curr.accountIndex}]: ${curr.modelCatalog.length} models`);
  console.log('Keys:', curr.modelCatalog.map((m) => m.key).join(', '));

  const hasChanges = !prev || added.length > 0 || removed.length > 0 || featChanges.length > 0;

  if (prev && (added.length > 0 || removed.length > 0 || featChanges.length > 0)) {
    const added56 = added.filter(isTarget56);
    const fields = [];

    if (added.length > 0) {
      fields.push({
        name: `Nové modely (${added.length})`,
        value: added.map((m) => `+ ${fmtModel(m)}`).join('\n').slice(0, 1024),
        inline: false,
      });
    }
    if (removed.length > 0) {
      fields.push({
        name: `Odebrané modely (${removed.length})`,
        value: removed.map((m) => `- ${fmtModel(m)}`).join('\n').slice(0, 1024),
        inline: false,
      });
    }
    if (featChanges.length > 0) {
      fields.push({
        name: 'Změny planFeatures',
        value: featChanges.map((c) => `\`${c.key}\`: \`${c.from}\` -> \`${c.to}\``).join('\n').slice(0, 1024),
        inline: false,
      });
    }
    fields.push({
      name: `Aktuální katalog (${curr.modelCatalog.length})`,
      value: curr.modelCatalog.map((m) => `\`${m.key}\``).join(', ').slice(0, 1024),
      inline: false,
    });

    const isBigAlert = added56.length > 0;
    const title = isBigAlert
      ? `AURA PŘIDALA CLAUDE 5.6! (${added56.map((m) => m.key).join(', ')})`
      : added.length > 0
        ? `Aura přidala nový model (${added.map((m) => m.key).join(', ')})`
        : 'Změna v Aura katalogu / planFeatures';

    await sendDiscord({
      content: isBigAlert ? '@everyone **Aura přidala 5.6 model do oficiálního katalogu!**' : undefined,
      embeds: [
        {
          title,
          color: isBigAlert ? 0x22c55e : added.length > 0 ? 0x3b82f6 : 0xf59e0b,
          fields,
          timestamp: nowIso,
          footer: { text: `aura-model-watcher · clientVersion=${CLIENT_VERSION}` },
        },
      ],
    });
    console.log('Discord notification sent.');
  } else if (SEND_TEST) {
    await sendDiscord({
      embeds: [
        {
          title: 'Aura Model Watcher — aktivní (test)',
          description: 'Kontrola běží na GitHub Actions každých ~15 min. Jakmile Aura přidá Opus 5.6 / Sonnet 5.6 (nebo jiný model), pošle sem alert.',
          color: 0x64748b,
          fields: [
            {
              name: `Aktuální katalog (${curr.modelCatalog.length} modelů)`,
              value: curr.modelCatalog.map((m) => `• ${fmtModel(m)}`).join('\n').slice(0, 1024),
              inline: false,
            },
            {
              name: 'planFeatures',
              value: Object.entries(currFeat)
                .map(([k, v]) => `\`${k}\`: \`${v}\``)
                .join(' · '),
              inline: false,
            },
          ],
          timestamp: nowIso,
          footer: { text: `aura-model-watcher · clientVersion=${CLIENT_VERSION}` },
        },
      ],
    });
    console.log('Test Discord notification sent.');
  } else {
    console.log('No changes detected.');
  }

  if (hasChanges) {
    saveState({
      updatedAt: nowIso,
      clientVersion: CLIENT_VERSION,
      modelCatalog: curr.modelCatalog,
      planFeatures: curr.planFeatures,
    });
    console.log('state.json updated.');
  }
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});

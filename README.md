# aura-model-watcher

GitHub Actions watcher kontrolující každých ~15 minut oficiální katalog modelů Aury (`/api/users/<sub>/planFeatures`) a posílající upozornění na Discord webhook, jakmile přibude nový model (speciální alert pro `opus-5.6` / `sonnet-5.6`) nebo se změní `planFeatures`.

## Secrets
- `AURA_ACCOUNTS` — JSON pole záložních read-only účtů `[{"email":"...","password":"..."}]`
- `AURA_SUPABASE_KEY` — Supabase publishable key
- `DISCORD_WEBHOOK` — cílový Discord webhook URL

## Manuální test
GitHub -> Actions -> **Watch Aura Models** -> **Run workflow** -> `send_test: true`.

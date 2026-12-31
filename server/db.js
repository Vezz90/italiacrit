const { Pool } = require('pg');
const { senzaSuperate } = require('./manuali-superati');
const bcrypt    = require('bcryptjs');

const DB_AVAILABLE = !!process.env.DATABASE_URL;

const pool = DB_AVAILABLE
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
    })
  : null;

// ── Helpers ──────────────────────────────────────────────────────────────────

const DB_MISSING_ERR = 'DATABASE_URL non impostato — funzione non disponibile in locale';

async function one(sql, params = []) {
  if (!pool) throw new Error(DB_MISSING_ERR);
  const { rows } = await pool.query(sql, params);
  return rows[0] || null;
}

async function all(sql, params = []) {
  if (!pool) throw new Error(DB_MISSING_ERR);
  const { rows } = await pool.query(sql, params);
  return rows;
}

async function run(sql, params = []) {
  if (!pool) throw new Error(DB_MISSING_ERR);
  return pool.query(sql, params);
}

// ── Schema ───────────────────────────────────────────────────────────────────

async function createSchema() {
  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id           SERIAL PRIMARY KEY,
      email        TEXT NOT NULL UNIQUE,
      password     TEXT,
      google_id    TEXT UNIQUE,
      role         TEXT NOT NULL DEFAULT 'appassionato',
      display_name TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_login   TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS entity_overrides (
      id          SERIAL PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id   TEXT NOT NULL,
      field       TEXT NOT NULL,
      new_value   TEXT,
      edited_by   INTEGER REFERENCES users(id),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(entity_type, entity_id, field)
    );

    CREATE TABLE IF NOT EXISTS athlete_profiles (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      atleta_id  TEXT,
      fci_code   TEXT,
      first_name TEXT,
      last_name  TEXT,
      team       TEXT,
      birth_year INTEGER,
      status     TEXT NOT NULL DEFAULT 'pending',
      notes      TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS team_profiles (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      team_id    TEXT,
      team_name  TEXT,
      status     TEXT NOT NULL DEFAULT 'pending',
      notes      TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS family_links (
      id               SERIAL PRIMARY KEY,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      linked_atleta_id TEXT NOT NULL,
      relation         TEXT NOT NULL DEFAULT 'parente',
      status           TEXT NOT NULL DEFAULT 'pending',
      notes            TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS gara_overrides (
      id         SERIAL PRIMARY KEY,
      gara_id    TEXT NOT NULL,
      field      TEXT NOT NULL,
      old_value  TEXT,
      new_value  TEXT,
      edited_by  INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(gara_id, field)
    );

    CREATE TABLE IF NOT EXISTS risultato_overrides (
      id            SERIAL PRIMARY KEY,
      risultato_key TEXT NOT NULL,
      field         TEXT NOT NULL,
      old_value     TEXT,
      new_value     TEXT,
      edited_by     INTEGER REFERENCES users(id),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(risultato_key, field)
    );

    CREATE TABLE IF NOT EXISTS manual_results (
      id                    SERIAL PRIMARY KEY,
      gara_id               TEXT NOT NULL,
      posizione             INTEGER NOT NULL,
      cognome               TEXT NOT NULL,
      nome                  TEXT NOT NULL DEFAULT '',
      atleta_id             TEXT NOT NULL,
      team                  TEXT DEFAULT '',
      team_id               TEXT DEFAULT '',
      tempo                 TEXT DEFAULT '',
      nome_gara             TEXT DEFAULT '',
      data                  TEXT DEFAULT '',
      categoria             TEXT DEFAULT '',
      genere                TEXT DEFAULT '',
      tipo                  TEXT DEFAULT '',
      moltiplicatore        INTEGER DEFAULT 1,
      campionato_regionale  BOOLEAN DEFAULT false,
      campionato_italiano   BOOLEAN DEFAULT false,
      regione               TEXT DEFAULT '',
      km                    TEXT DEFAULT '',
      media                 TEXT DEFAULT '',
      punti_base            INTEGER DEFAULT 0,
      punti_effettivi       INTEGER DEFAULT 0,
      edited_by             INTEGER REFERENCES users(id),
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(gara_id, posizione)
    );

    CREATE TABLE IF NOT EXISTS race_photos (
      id           SERIAL PRIMARY KEY,
      gara_id      TEXT NOT NULL,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      display_name TEXT,
      filename     TEXT NOT NULL,
      caption      TEXT DEFAULT '',
      photographer TEXT DEFAULT '',
      status       TEXT NOT NULL DEFAULT 'pending',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- ── Media / Fotografi ──────────────────────────────────────────────────────

    CREATE TABLE IF NOT EXISTS media_profiles (
      id           SERIAL PRIMARY KEY,
      user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL,
      bio          TEXT    DEFAULT '',
      website      TEXT    DEFAULT '',
      instagram    TEXT    DEFAULT '',
      cover_url    TEXT    DEFAULT '',
      status       TEXT    NOT NULL DEFAULT 'pending',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS media_albums (
      id               SERIAL PRIMARY KEY,
      media_profile_id INTEGER NOT NULL REFERENCES media_profiles(id) ON DELETE CASCADE,
      gara_id          TEXT,
      title            TEXT NOT NULL,
      description      TEXT DEFAULT '',
      cover_url        TEXT DEFAULT '',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS media_photos (
      id         SERIAL PRIMARY KEY,
      album_id   INTEGER NOT NULL REFERENCES media_albums(id) ON DELETE CASCADE,
      filename   TEXT,
      ext_url    TEXT,
      caption    TEXT DEFAULT '',
      ord        INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function seedAdmin() {
  const existing = await one(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
  if (!existing) {
    // In produzione non si crea mai un amministratore con password nota
    // (stava nel repository pubblico): l'account si crea a mano.
    if (process.env.RENDER || process.env.NODE_ENV === 'production') {
      console.warn('[db] Nessun amministratore presente: in produzione non creo un account predefinito, va creato a mano.');
      return;
    }
    const hash = bcrypt.hashSync('admin2026', 10);
    await run(
      `INSERT INTO users (email, password, role, display_name) VALUES ($1, $2, 'admin', 'Amministratore')`,
      ['admin@italiacrit.local', hash]
    );
    console.log('[db] Admin creato: admin@italiacrit.local / admin2026');
  }
}

async function migrate() {
  // Aggiunte colonne successive — idempotenti grazie a IF NOT EXISTS
  const migrations = [
    `ALTER TABLE media_profiles ADD COLUMN IF NOT EXISTS facebook TEXT DEFAULT ''`,
    // 'foto' | 'video' | 'entrambi' — scelto in fase di registrazione/profilo,
    // determina se il pannello mostra la gestione album foto, video, o entrambi.
    `ALTER TABLE media_profiles ADD COLUMN IF NOT EXISTS media_type TEXT DEFAULT 'foto'`,
    `CREATE TABLE IF NOT EXISTS media_videos (
      id               SERIAL PRIMARY KEY,
      media_profile_id INTEGER NOT NULL REFERENCES media_profiles(id) ON DELETE CASCADE,
      gara_id          TEXT,
      palinsesto       TEXT NOT NULL DEFAULT 'vlog',
      title            TEXT NOT NULL,
      description      TEXT DEFAULT '',
      source_type      TEXT NOT NULL DEFAULT 'link',
      url              TEXT,
      filename         TEXT,
      thumbnail_url    TEXT DEFAULT '',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS views INTEGER NOT NULL DEFAULT 0`,
    // Data di pubblicazione reale su YouTube/piattaforma (diversa da created_at,
    // che è quando NOI l'abbiamo importato) — permette di ordinare i video di
    // un canale dal più recente al più vecchio come li ha pubblicati l'autore.
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ`,
    // Nome della playlist/rubrica di provenienza (solo per import da playlist
    // specifica, es. "Ciclismo 360" vs "A Ruota Libera" dello stesso canale
    // Eurosport) — senza questo, due playlist diverse dello stesso canale
    // finivano mescolate senza modo di distinguerle nel profilo del creator.
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS series TEXT`,
    // Slug leggibile per condividere un profilo (es. /media/dnf-podcast)
    // invece del solo ID numerico — generato da display_name, univoco.
    `ALTER TABLE media_profiles ADD COLUMN IF NOT EXISTS slug TEXT`,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'media_profiles_slug_key') THEN
         ALTER TABLE media_profiles ADD CONSTRAINT media_profiles_slug_key UNIQUE (slug);
       END IF;
     END $$;`,
    // Sistema dirette per i creator, stesso concetto già usato per le gare:
    // is_live = questo video È (o È STATO) trasmesso in diretta; live_ended
    // si aggiorna quando YouTube segna la trasmissione conclusa (controllato
    // periodicamente, vedi syncMediaChannels); scheduled_start = orario di
    // una diretta programmata ma non ancora iniziata (countdown).
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS is_live BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS live_ended BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE media_videos ADD COLUMN IF NOT EXISTS scheduled_start TIMESTAMPTZ`,
    // Atleti aggiunti manualmente (da un team per un corridore mai scrapato
    // dalla FCI, o da un atleta che si auto-registra senza trovare il proprio
    // atleta_id) — niente risultati/punti finché non compaiono davvero nei
    // dati FCI scrapati, ma comunque visibili nel roster del team e con una
    // pagina propria (stesso trattamento di data/extra_roster.json, solo
    // scrivibile via API invece che a mano). Visibili subito, nessuna
    // approvazione admin richiesta.
    `CREATE TABLE IF NOT EXISTS manual_athletes (
      atleta_id   TEXT PRIMARY KEY,
      cognome     TEXT NOT NULL,
      nome        TEXT NOT NULL,
      team_id     TEXT,
      team        TEXT,
      categoria   TEXT,
      genere      TEXT DEFAULT 'M',
      created_by  INTEGER,
      source      TEXT NOT NULL DEFAULT 'team',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Contatore visualizzazioni per i video del sistema esistente
    // (videos.json: gara, dirette, presentazioni, programmi TV, altro) —
    // non hanno un ID numerico stabile, si tracciano per "chiave" testuale
    // (gara_id/bucket + url del video, costruita lato frontend).
    `CREATE TABLE IF NOT EXISTS video_views (
      video_key  TEXT PRIMARY KEY,
      views      INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT`,
    `ALTER TABLE users ALTER COLUMN password DROP NOT NULL`,
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_google_id_key') THEN
         ALTER TABLE users ADD CONSTRAINT users_google_id_key UNIQUE (google_id);
       END IF;
     END $$`,
    // Cancellare un utente non deve fallire solo perché in passato ha
    // modificato un campo tracciato in una di queste tabelle "_overrides"
    // (o un risultato manuale): manteniamo la modifica storica, perdiamo
    // solo l'attribuzione "chi l'ha fatta".
    `ALTER TABLE entity_overrides DROP CONSTRAINT IF EXISTS entity_overrides_edited_by_fkey`,
    `ALTER TABLE entity_overrides ADD CONSTRAINT entity_overrides_edited_by_fkey
       FOREIGN KEY (edited_by) REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE gara_overrides DROP CONSTRAINT IF EXISTS gara_overrides_edited_by_fkey`,
    `ALTER TABLE gara_overrides ADD CONSTRAINT gara_overrides_edited_by_fkey
       FOREIGN KEY (edited_by) REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE risultato_overrides DROP CONSTRAINT IF EXISTS risultato_overrides_edited_by_fkey`,
    `ALTER TABLE risultato_overrides ADD CONSTRAINT risultato_overrides_edited_by_fkey
       FOREIGN KEY (edited_by) REFERENCES users(id) ON DELETE SET NULL`,
    `ALTER TABLE manual_results DROP CONSTRAINT IF EXISTS manual_results_edited_by_fkey`,
    `ALTER TABLE manual_results ADD CONSTRAINT manual_results_edited_by_fkey
       FOREIGN KEY (edited_by) REFERENCES users(id) ON DELETE SET NULL`,
    `CREATE TABLE IF NOT EXISTS media_purchase_requests (
      id               SERIAL PRIMARY KEY,
      media_photo_id   INTEGER NOT NULL REFERENCES media_photos(id) ON DELETE CASCADE,
      requester_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      message          TEXT DEFAULT '',
      status           TEXT NOT NULL DEFAULT 'pending',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS media_athlete_shares (
      id               SERIAL PRIMARY KEY,
      media_photo_id   INTEGER NOT NULL REFERENCES media_photos(id) ON DELETE CASCADE,
      athlete_profile_id INTEGER REFERENCES athlete_profiles(id) ON DELETE CASCADE,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(media_photo_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS notifications (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type       TEXT NOT NULL DEFAULT 'info',
      title      TEXT NOT NULL,
      body       TEXT DEFAULT '',
      data       JSONB DEFAULT '{}',
      read       BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC)`,
    // ── Messaggistica diretta ─────────────────────────────────────────────────
    `CREATE TABLE IF NOT EXISTS conversations (
      id         SERIAL PRIMARY KEY,
      user_a     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      last_msg   TEXT DEFAULT '',
      last_at    TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT conv_order CHECK (user_a < user_b)
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_conv_unique ON conversations(user_a, user_b)`,
    `CREATE TABLE IF NOT EXISTS messages (
      id              SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body            TEXT NOT NULL,
      read            BOOLEAN NOT NULL DEFAULT FALSE,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at)`,
    // ── Profilo personale dell'utente (tutti i ruoli) ─────────────────────────
    `CREATE TABLE IF NOT EXISTS user_details (
      user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      bio            TEXT DEFAULT '',
      location       TEXT DEFAULT '',
      instagram      TEXT DEFAULT '',
      facebook       TEXT DEFAULT '',
      strava         TEXT DEFAULT '',
      website        TEXT DEFAULT '',
      specialty      TEXT DEFAULT '',
      birth_year     TEXT DEFAULT '',
      favorite_team  TEXT DEFAULT '',
      staff_role     TEXT DEFAULT '',
      public_contact  TEXT DEFAULT '',
      favorite_rider  TEXT DEFAULT '',
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE user_details ADD COLUMN IF NOT EXISTS favorite_rider TEXT DEFAULT ''`,
    // Partecipazione gare dichiarata dall'atleta
    `CREATE TABLE IF NOT EXISTS race_participations (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      gara_id    TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'yes',
      note       TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, gara_id)
    )`,
    // Push notifications — subscription dei browser/PWA (anche utenti anonimi)
    `CREATE TABLE IF NOT EXISTS push_subscriptions (
      id         SERIAL PRIMARY KEY,
      endpoint   TEXT NOT NULL UNIQUE,
      p256dh     TEXT NOT NULL,
      auth       TEXT NOT NULL,
      user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Tag dei corridori presenti in una foto gara (CSV di atleta_id).
    // Permette di assegnare la foto ai profili atleta/team corretti, anche
    // quando chi è ritratto non è il vincitore della gara.
    `ALTER TABLE race_photos ADD COLUMN IF NOT EXISTS atleta_ids TEXT DEFAULT ''`,
    // km/media del risultato manuale: normalmente ereditati dalla gara (stessi km
    // per tutti), ma un admin può forzarli (es. prima gara mai inserita per quella corsa)
    `ALTER TABLE manual_results ADD COLUMN IF NOT EXISTS km TEXT DEFAULT ''`,
    `ALTER TABLE manual_results ADD COLUMN IF NOT EXISTS media TEXT DEFAULT ''`,
    // 29/11/2026: ordini d'arrivo di ciclocross inseriti a mano. Restano separati dalla strada:
    // getAllManualResults legge solo la strada, getCxManualResults solo il ciclocross
    `ALTER TABLE manual_results ADD COLUMN IF NOT EXISTS disciplina TEXT DEFAULT 'strada'`,
    // Gare a squadre (es. cronometro a squadre): la FCI pubblica UNA sola riga
    // per team, che lo scraper interpreta come un finto "atleta" (il nome
    // squadra spezzato in cognome/nome). Prima questo vincolo permetteva un
    // solo risultato manuale per posizione, quindi non si potevano accreditare
    // più corridori reali (i componenti del team) sulla stessa posizione.
    // Include l'atleta_id nel vincolo: più righe possono condividere la
    // posizione purché siano corridori diversi.
    `ALTER TABLE manual_results DROP CONSTRAINT IF EXISTS manual_results_gara_id_posizione_key`,
    `ALTER TABLE manual_results ADD CONSTRAINT manual_results_gara_pos_atleta_key UNIQUE (gara_id, posizione, atleta_id)`,
    // Testo narrativo generato da Claude per la pagina pubblica di una gara
    // (tra foto e classifica) — persistito così non va rigenerato ad ogni
    // visita e sopravvive ai redeploy. generated_at serve per capire quali
    // gare vanno ricontrollate quando i risultati cambiano dopo la corsa
    // (correzioni FCI, risultati PCS esteri che arrivano in ritardo).
    `CREATE TABLE IF NOT EXISTS gara_narratives (
      gara_id      TEXT PRIMARY KEY,
      text         TEXT NOT NULL,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    // Storico squadre: un team_id è generato dal nome (slug) — cambia ogni
    // volta che cambia lo sponsor principale, anche se è lo stesso club.
    // Questa tabella collega team_id di anni diversi che sono probabilmente
    // la STESSA squadra, rilevati da uno script offline (roster in comune
    // fra una stagione e la successiva, vedi server/detect-team-lineage.js)
    // e confermati/rifiutati da un admin prima di essere mostrati sul sito
    // — mai auto-collegati, il rischio di falsi positivi (corridori passati
    // in blocco a una squadra rivale, non la stessa squadra rinominata) è
    // reale, verificato dal vivo sui dati.
    `CREATE TABLE IF NOT EXISTS team_lineage (
      id              SERIAL PRIMARY KEY,
      team_id_from     TEXT NOT NULL,
      team_from        TEXT NOT NULL,
      season_from      TEXT NOT NULL,
      team_id_to       TEXT NOT NULL,
      team_to          TEXT NOT NULL,
      season_to        TEXT NOT NULL,
      common_riders    INTEGER NOT NULL,
      overlap_ratio    NUMERIC NOT NULL,
      name_similarity  NUMERIC,
      status           TEXT NOT NULL DEFAULT 'pending',
      reviewed_by      INTEGER REFERENCES users(id),
      reviewed_at      TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(team_id_from, team_id_to, season_from, season_to)
    )`,
    // Registro delle modifiche fatte dagli utenti al proprio profilo (foto, dati,
    // collegamenti): l'admin le vede nella sezione "Novità profili" e può
    // approvarle o annullarle dopo.
    `CREATE TABLE IF NOT EXISTS profile_changes (
      id           SERIAL PRIMARY KEY,
      user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      role         TEXT,
      kind         TEXT NOT NULL,
      entity_type  TEXT,
      entity_id    TEXT,
      label        TEXT,
      field        TEXT,
      old_value    TEXT,
      new_value    TEXT,
      status       TEXT NOT NULL DEFAULT 'nuovo',
      reviewed_by  INTEGER REFERENCES users(id),
      reviewed_at  TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS profile_changes_status_idx ON profile_changes (status, created_at DESC)`,
    // Imbuto dell'iscrizione: solo contatori anonimi per giorno ed evento (nessun dato personale)
    // Presenza degli iscritti: ultimo segnale, visite, tempo totale; e le ultime pagine viste
    `CREATE TABLE IF NOT EXISTS user_presence (
      user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      visits        INTEGER NOT NULL DEFAULT 1,
      total_seconds INTEGER NOT NULL DEFAULT 0,
      last_page     TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS user_pages (
      id       BIGSERIAL PRIMARY KEY,
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      page     TEXT NOT NULL,
      title    TEXT,
      seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS user_pages_user_idx ON user_pages (user_id, seen_at DESC)`,
    // Statistiche interne del sito: solo contatori aggregati per giorno, nessun cookie e nessun dato personale.
    // visit_hashes tiene un codice casuale per visitatore (cambia ogni giorno) solo per contare gli unici: si cancella dopo 2 giorni.
    `CREATE TABLE IF NOT EXISTS site_daily (
      day DATE PRIMARY KEY, pageviews INTEGER NOT NULL DEFAULT 0, visitatori INTEGER NOT NULL DEFAULT 0, sessioni INTEGER NOT NULL DEFAULT 0
    )`,
    // Registro dei consumi dell'AI (Redazione): una riga per chiamata a Claude, costo stimato in dollari
    `CREATE TABLE IF NOT EXISTS ai_usage (
      id BIGSERIAL PRIMARY KEY, ts TIMESTAMPTZ NOT NULL DEFAULT NOW(), mese TEXT NOT NULL, modello TEXT NOT NULL,
      uso TEXT, token_in INTEGER NOT NULL DEFAULT 0, token_out INTEGER NOT NULL DEFAULT 0, ricerche INTEGER NOT NULL DEFAULT 0,
      costo_usd NUMERIC(10,5) NOT NULL DEFAULT 0, esito TEXT NOT NULL DEFAULT 'ok'
    )`,
    `CREATE INDEX IF NOT EXISTS ai_usage_mese_idx ON ai_usage (mese, ts DESC)`,
    // Storico importato da Google Analytics (prima dell'avvio dei conteggi interni): giorno / pagina / fonte
    `CREATE TABLE IF NOT EXISTS ga_storico (
      kind TEXT NOT NULL, key TEXT NOT NULL, a INTEGER NOT NULL DEFAULT 0, b INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (kind, key)
    )`,
    `CREATE TABLE IF NOT EXISTS visit_hashes (day DATE NOT NULL, h TEXT NOT NULL, PRIMARY KEY (day, h))`,
    `CREATE TABLE IF NOT EXISTS page_daily (day DATE NOT NULL, page TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, page))`,
    `CREATE TABLE IF NOT EXISTS dim_daily (day DATE NOT NULL, dim TEXT NOT NULL, val TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, dim, val))`,
    `CREATE TABLE IF NOT EXISTS funnel_events (
      day    DATE    NOT NULL,
      event  TEXT    NOT NULL,
      n      INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event)
    )`,
    // ── Fase 0 sicurezza (29/11/2026) ──
    // Email verificata e versione della sessione: alzando sessione_ver tutti i token
    // emessi prima smettono di valere (reset password, recupero dell'account con Google).
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verificata_il TIMESTAMPTZ`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS sessione_ver INTEGER NOT NULL DEFAULT 0`,
    // Solo gli indirizzi Gmail agganciati a Google si considerano verificati: per gli
    // altri domini il vecchio flusso non controllava email_verified.
    `UPDATE users SET email_verificata_il = COALESCE(last_login, created_at)
       WHERE email_verificata_il IS NULL AND google_id IS NOT NULL
         AND (LOWER(email) LIKE '%@gmail.com' OR LOWER(email) LIKE '%@googlemail.com')`,
    // Atleta creato a mano da chi si iscrive: resta nascosto finché l'admin approva la richiesta.
    `ALTER TABLE manual_athletes ADD COLUMN IF NOT EXISTS in_attesa BOOLEAN NOT NULL DEFAULT FALSE`,
    // Richiesta di gestire un profilo media già esistente: la proprietà passa solo all'approvazione.
    `CREATE TABLE IF NOT EXISTS media_claims (
      id               SERIAL PRIMARY KEY,
      media_profile_id INTEGER NOT NULL REFERENCES media_profiles(id) ON DELETE CASCADE,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status           TEXT NOT NULL DEFAULT 'pending',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decided_at       TIMESTAMPTZ
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS media_claims_un_pending ON media_claims (user_id) WHERE status = 'pending'`,
    `ALTER TABLE media_claims ENABLE ROW LEVEL SECURITY`,
    // 05/12/2026: 11 tabelle erano leggibili e modificabili da chiunque con la chiave pubblica di Supabase (analisi in
    // _locale/documentazione/supabase-11-tabelle.md). Il server le usa come proprietario (postgres) o con la chiave
    // segreta (service_role): entrambi passano oltre l'RLS, quindi per il sito non cambia nulla. Si chiude l'accesso
    // pubblico (anon, authenticated) anche alle sequenze collegate e alle tabelle future.
    `DO $$
     DECLARE t text; s record;
     BEGIN
       FOREACH t IN ARRAY ARRAY['ai_usage','dim_daily','funnel_events','ga_storico','page_daily','profile_changes',
                                'regional_champion_titles','site_daily','user_pages','user_presence','visit_hashes'] LOOP
         IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
         EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
         EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
         FOR s IN SELECT c.relname FROM pg_depend d JOIN pg_class c ON c.oid = d.objid AND c.relkind = 'S'
                  WHERE d.refobjid = format('public.%I', t)::regclass LOOP
           EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM anon, authenticated', s.relname);
         END LOOP;
       END LOOP;
     END $$`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated`,
    // ── Regole dei messaggi (09/12/2026): blocco, segnalazione, divieto deciso dall'admin ──
    `CREATE TABLE IF NOT EXISTS message_blocks (
      blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (blocker_id, blocked_id)
    )`,
    `CREATE TABLE IF NOT EXISTS message_reports (
      id              SERIAL PRIMARY KEY,
      reporter_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reported_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id      INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      reason          TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'aperta',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
      closed_at       TIMESTAMPTZ,
      outcome         TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_message_reports_status ON message_reports(status, created_at DESC)`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS messaggi_vietati BOOLEAN NOT NULL DEFAULT FALSE`,
    `ALTER TABLE message_blocks ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE message_reports ENABLE ROW LEVEL SECURITY`,
    `REVOKE ALL ON TABLE message_blocks, message_reports FROM anon, authenticated`,
    `REVOKE ALL ON SEQUENCE message_reports_id_seq FROM anon, authenticated`,
    // 10/12/2026: lo stesso telefono riceve le notifiche di tutti gli account con cui ci si è entrati.
    // push_subscriptions resta una riga per dispositivo; qui gli account legati a ogni dispositivo.
    `CREATE TABLE IF NOT EXISTS push_subscription_users (
      endpoint   TEXT NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (endpoint, user_id)
    )`,
    `INSERT INTO push_subscription_users (endpoint, user_id)
       SELECT endpoint, user_id FROM push_subscriptions WHERE user_id IS NOT NULL ON CONFLICT DO NOTHING`,
    `CREATE INDEX IF NOT EXISTS idx_push_subscription_users_user ON push_subscription_users(user_id)`,
    `ALTER TABLE push_subscription_users ENABLE ROW LEVEL SECURITY`,
    `REVOKE ALL ON TABLE push_subscription_users FROM anon, authenticated`,
    // ── ICS Virtual Cycling (21/12/2026): i giri fatti sui rulli con l'app, inviati dall'utente collegato ──
    `CREATE TABLE IF NOT EXISTS vc_giri (
      id          SERIAL PRIMARY KEY,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      titolo      TEXT NOT NULL,
      percorso    TEXT,
      allenamento TEXT,
      km          REAL NOT NULL,
      secondi     INTEGER NOT NULL,
      disl        INTEGER,
      watt_medi   INTEGER,
      watt_max    INTEGER,
      fc_media    INTEGER,
      fc_max      INTEGER,
      kj          INTEGER,
      pianta      JSONB,
      profilo     JSONB,
      serie       JSONB,
      app_ver     TEXT,
      fatto_il    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS vc_giri_user_idx ON vc_giri (user_id, fatto_il DESC)`,
    `ALTER TABLE vc_giri ENABLE ROW LEVEL SECURITY`,
    `REVOKE ALL ON TABLE vc_giri FROM anon, authenticated`,
    `REVOKE ALL ON SEQUENCE vc_giri_id_seq FROM anon, authenticated`,
  ];
  for (const sql of migrations) {
    try { await run(sql); } catch (e) { console.warn('[migrate]', e.message); }
  }
}

// Più istruzioni nella stessa transazione: fn riceve q(sql, params) → rows.
async function tx(fn) {
  if (!pool) throw new Error(DB_MISSING_ERR);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(async (sql, params = []) => (await client.query(sql, params)).rows);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    throw e;
  } finally { client.release(); }
}

async function init() {
  if (!DB_AVAILABLE) {
    console.warn('[db] DATABASE_URL mancante — modalità locale senza DB');
    return;
  }
  await createSchema();
  await migrate();
  await seedAdmin();
  console.log('[db] PostgreSQL pronto');
}

// ── Query helpers ─────────────────────────────────────────────────────────────

function _slugify(s) {
  return String(s || '')
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'creator';
}
// Genera uno slug univoco (aggiunge -2, -3, ... in caso di collisione) —
// usato alla creazione/aggiornamento del display_name di un profilo media.
async function _uniqueSlug(displayName, excludeId) {
  const base = _slugify(displayName);
  let slug = base, n = 1;
  while (true) {
    const clash = excludeId
      ? await one(`SELECT id FROM media_profiles WHERE slug = $1 AND id != $2`, [slug, excludeId])
      : await one(`SELECT id FROM media_profiles WHERE slug = $1`, [slug]);
    if (!clash) return slug;
    n++;
    slug = `${base}-${n}`;
  }
}

const queries = {
  // ICS Virtual Cycling: giri inviati dall'app (sempre filtrati per utente)
  vcInserisciGiro: (u, g) =>
    one(`INSERT INTO vc_giri (user_id, titolo, percorso, allenamento, km, secondi, disl, watt_medi, watt_max, fc_media, fc_max, kj, pianta, profilo, serie, app_ver, fatto_il)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::jsonb,$16,$17) RETURNING id, fatto_il`,
      [u, g.titolo, g.percorso, g.allenamento, g.km, g.secondi, g.disl, g.watt_medi, g.watt_max, g.fc_media, g.fc_max, g.kj,
       JSON.stringify(g.pianta), JSON.stringify(g.profilo), JSON.stringify(g.serie), g.app_ver, g.fatto_il]),
  vcGiri: (u) =>
    all(`SELECT id, titolo, percorso, allenamento, km, secondi, disl, watt_medi, watt_max, fc_media, kj, fatto_il
           FROM vc_giri WHERE user_id = $1 ORDER BY fatto_il DESC LIMIT 500`, [u]),
  vcGiro: (u, id) => one(`SELECT * FROM vc_giri WHERE user_id = $1 AND id = $2`, [u, id]),
  vcCancellaGiro: (u, id) => run(`DELETE FROM vc_giri WHERE user_id = $1 AND id = $2`, [u, id]),
  // Auth
  getUserByEmail:  (email) =>
    one(`SELECT * FROM users WHERE LOWER(email) = LOWER($1)`, [email]),

  getUserByGoogleId: (googleId) =>
    one(`SELECT * FROM users WHERE google_id = $1`, [googleId]),

  getUserById: (id) =>
    one(`SELECT id, email, role, display_name, created_at, last_login,
                (email_verificata_il IS NOT NULL) AS email_verificata, sessione_ver
           FROM users WHERE id = $1`, [id]),

  // Solo ciò che serve a requireAuth: ruolo attuale e versione della sessione.
  getAuthState: (id) =>
    one(`SELECT id, role, sessione_ver FROM users WHERE id = $1`, [id]),

  createUser: ({ email, password, role, display_name, google_id, email_verificata }) =>
    one(
      `INSERT INTO users (email, password, role, display_name, google_id, email_verificata_il)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN NOW() END)
       RETURNING id, email, role, display_name, created_at,
                 (email_verificata_il IS NOT NULL) AS email_verificata, sessione_ver`,
      [email, password || null, role, display_name, google_id || null, !!email_verificata]
    ),

  // Il link ricevuto per email conferma l'indirizzo, solo se è ancora quello dell'account.
  markEmailVerified: (id, email) =>
    one(`UPDATE users SET email_verificata_il = COALESCE(email_verificata_il, NOW())
          WHERE id = $1 AND LOWER(email) = LOWER($2) RETURNING id`, [id, email]),

  // Google conferma un'email registrata con password ma mai verificata: chi l'aveva
  // registrata perde l'accesso (password tolta, sessioni precedenti annullate).
  recoverAccountWithGoogle: (id, googleId) =>
    one(`UPDATE users SET google_id = $2, password = NULL, email_verificata_il = NOW(),
                sessione_ver = sessione_ver + 1
          WHERE id = $1 AND (google_id IS NULL OR google_id = $2)
          RETURNING id`, [id, googleId]),

  // Aggancia Google solo se l'account non ne ha già un altro.
  linkGoogleId: (id, googleId) =>
    one(`UPDATE users SET google_id = $2, email_verificata_il = COALESCE(email_verificata_il, NOW())
          WHERE id = $1 AND (google_id IS NULL OR google_id = $2) RETURNING id`, [id, googleId]),

  updateLastLogin: (id) =>
    run(`UPDATE users SET last_login = NOW() WHERE id = $1`, [id]),

  // Nuova password dal link di reset: vale anche come verifica dell'email e chiude le altre sessioni.
  updatePassword: (id, passwordHash) =>
    one(`UPDATE users SET password = $2, sessione_ver = sessione_ver + 1,
                email_verificata_il = COALESCE(email_verificata_il, NOW())
          WHERE id = $1 RETURNING id`, [id, passwordHash]),

  updateUserRole: (id, role) =>
    one(
      `UPDATE users SET role = $2 WHERE id = $1
       RETURNING id, email, role, display_name, created_at, last_login`,
      [id, role]
    ),

  deleteUser: (id) =>
    run(`DELETE FROM users WHERE id = $1`, [id]),

  // Profilo personale (campi liberi dell'utente)
  getUserDetails: (user_id) =>
    one(`SELECT * FROM user_details WHERE user_id = $1`, [user_id]),

  upsertUserDetails: (d) =>
    one(
      `INSERT INTO user_details
         (user_id, bio, location, instagram, facebook, strava, website,
          specialty, birth_year, favorite_team, staff_role, public_contact, favorite_rider, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         bio=$2, location=$3, instagram=$4, facebook=$5, strava=$6, website=$7,
         specialty=$8, birth_year=$9, favorite_team=$10, staff_role=$11,
         public_contact=$12, favorite_rider=$13, updated_at=NOW()
       RETURNING *`,
      [d.user_id, d.bio, d.location, d.instagram, d.facebook, d.strava, d.website,
       d.specialty, d.birth_year, d.favorite_team, d.staff_role, d.public_contact, d.favorite_rider||'']
    ),

  // Partecipazione gare
  getRaceParticipations: (user_id) =>
    all(`SELECT gara_id, status, note FROM race_participations WHERE user_id = $1`, [user_id]),

  upsertRaceParticipation: (user_id, gara_id, status, note) =>
    run(
      `INSERT INTO race_participations (user_id, gara_id, status, note)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, gara_id) DO UPDATE SET status=$3, note=$4`,
      [user_id, gara_id, status, note||'']
    ),

  deleteRaceParticipation: (user_id, gara_id) =>
    run(`DELETE FROM race_participations WHERE user_id=$1 AND gara_id=$2`, [user_id, gara_id]),

  // Athlete profiles
  getAthleteProfile: (user_id) =>
    one(`SELECT * FROM athlete_profiles WHERE user_id = $1`, [user_id]),

  // Account collegati a un atleta_id (per notificare chi viene taggato).
  getProfilesByAtletaId: (atleta_id) =>
    all(`SELECT user_id, status FROM athlete_profiles WHERE atleta_id = $1`, [atleta_id]),

  createAthleteProfile: ({ user_id, atleta_id, fci_code, first_name, last_name, team, birth_year, status }) =>
    run(
      `INSERT INTO athlete_profiles (user_id, atleta_id, fci_code, first_name, last_name, team, birth_year, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [user_id, atleta_id, fci_code, first_name, last_name, team, birth_year, status]
    ),

  // Si decide solo una richiesta ancora in attesa (null = già decisa o inesistente).
  // Approvando, l'atleta creato a mano da quella richiesta diventa pubblico.
  approveAthleteProfile: (id) => tx(async (q) => {
    const [p] = await q(`UPDATE athlete_profiles SET status = 'active' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]);
    if (p && p.atleta_id) await q(`UPDATE manual_athletes SET in_attesa = FALSE WHERE atleta_id = $1 AND created_by = $2 AND in_attesa`, [p.atleta_id, p.user_id]);
    return p || null;
  }),

  rejectAthleteProfile: (id) =>
    one(`UPDATE athlete_profiles SET status = 'rejected' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  // Una richiesta rifiutata si può ripresentare: la vecchia riga si toglie.
  deleteRejectedAthleteProfile: (user_id) =>
    run(`DELETE FROM athlete_profiles WHERE user_id = $1 AND status = 'rejected'`, [user_id]),

  // Richiesta atleta (ed eventuale atleta creato a mano, nascosto) nella stessa transazione.
  createAthleteRequest: ({ profile, manual, birthYear }) => tx(async (q) => {
    if (manual) {
      await q(`INSERT INTO manual_athletes (atleta_id, cognome, nome, team_id, team, categoria, genere, created_by, source, in_attesa)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'self', TRUE)`,
        [manual.atleta_id, manual.cognome, manual.nome, manual.team_id || null, manual.team || null, manual.categoria || null, manual.genere || 'M', manual.created_by]);
      if (birthYear) {
        await q(`INSERT INTO entity_overrides (entity_type, entity_id, field, new_value, edited_by)
                 VALUES ('atleta', $1, 'anno_nascita', $2, $3)
                 ON CONFLICT (entity_type, entity_id, field) DO UPDATE SET new_value = $2, edited_by = $3, created_at = NOW()`,
          [manual.atleta_id, String(birthYear), manual.created_by]);
      }
    }
    const [row] = await q(`INSERT INTO athlete_profiles (user_id, atleta_id, fci_code, first_name, last_name, team, birth_year, status)
                           VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending') RETURNING *`,
      [profile.user_id, profile.atleta_id, profile.fci_code, profile.first_name, profile.last_name, profile.team, profile.birth_year]);
    return row;
  }),

  // Team profiles
  getTeamProfile: (user_id) =>
    one(`SELECT * FROM team_profiles WHERE user_id = $1`, [user_id]),

  createTeamProfile: ({ user_id, team_id, team_name, status }) =>
    run(
      `INSERT INTO team_profiles (user_id, team_id, team_name, status) VALUES ($1, $2, $3, $4)`,
      [user_id, team_id, team_name, status]
    ),

  approveTeamProfile: (id) =>
    one(`UPDATE team_profiles SET status = 'active' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  rejectTeamProfile: (id) =>
    one(`UPDATE team_profiles SET status = 'rejected' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  deleteRejectedTeamProfile: (user_id) =>
    run(`DELETE FROM team_profiles WHERE user_id = $1 AND status = 'rejected'`, [user_id]),

  // Atleti aggiunti manualmente (roster team o auto-registrazione) — vedi
  // migrazione manual_athletes sopra.
  // Anche quelli in attesa (serve a non riusare lo stesso ID).
  getManualAthlete: (atleta_id) =>
    one(`SELECT * FROM manual_athletes WHERE atleta_id = $1`, [atleta_id]),

  // Solo quelli pubblici (anteprime, schede).
  getPublicManualAthlete: (atleta_id) =>
    one(`SELECT * FROM manual_athletes WHERE atleta_id = $1 AND NOT in_attesa`, [atleta_id]),

  getAllManualAthletes: () =>
    all(`SELECT * FROM manual_athletes WHERE NOT in_attesa ORDER BY created_at DESC`),

  createManualAthlete: ({ atleta_id, cognome, nome, team_id, team, categoria, genere, created_by, source }) =>
    one(
      `INSERT INTO manual_athletes (atleta_id, cognome, nome, team_id, team, categoria, genere, created_by, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [atleta_id, cognome, nome, team_id || null, team || null, categoria || null, genere || 'M', created_by || null, source || 'team']
    ),

  // Testo narrativo AI per la pagina pubblica di una gara — vedi migrazione
  // gara_narratives sopra.
  getGaraNarrative: (gara_id) =>
    one(`SELECT * FROM gara_narratives WHERE gara_id = $1`, [gara_id]),

  getAllGaraNarrativeIds: () =>
    all(`SELECT gara_id, generated_at FROM gara_narratives`),

  upsertGaraNarrative: (gara_id, text) =>
    run(
      `INSERT INTO gara_narratives (gara_id, text, generated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (gara_id) DO UPDATE SET text = $2, generated_at = NOW()`,
      [gara_id, text]
    ),

  // Family links
  createFamilyLink: ({ user_id, linked_atleta_id, relation, status }) =>
    run(
      `INSERT INTO family_links (user_id, linked_atleta_id, relation, status) VALUES ($1, $2, $3, $4)`,
      [user_id, linked_atleta_id, relation, status]
    ),

  getFamilyLinks: (user_id) =>
    all(`SELECT * FROM family_links WHERE user_id = $1`, [user_id]),

  approveFamilyLink: (id) =>
    one(`UPDATE family_links SET status = 'active' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  rejectFamilyLink: (id) =>
    one(`UPDATE family_links SET status = 'rejected' WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  // Rivendicazione di un profilo media esistente (vedi media_claims).
  createMediaClaim: (media_profile_id, user_id) =>
    one(`INSERT INTO media_claims (media_profile_id, user_id) VALUES ($1, $2) RETURNING *`, [media_profile_id, user_id]),

  getPendingMediaClaimByUser: (user_id) =>
    one(`SELECT c.*, mp.display_name FROM media_claims c JOIN media_profiles mp ON mp.id = c.media_profile_id
          WHERE c.user_id = $1 AND c.status = 'pending'`, [user_id]),

  // La proprietà passa solo se il profilo è ancora libero e l'utente non ne ha già uno.
  approveMediaClaim: (id) => tx(async (q) => {
    const [c] = await q(`UPDATE media_claims SET status = 'active', decided_at = NOW() WHERE id = $1 AND status = 'pending' RETURNING *`, [id]);
    if (!c) return null;
    const [gia] = await q(`SELECT id FROM media_profiles WHERE user_id = $1`, [c.user_id]);
    if (gia) throw new Error('L\'utente ha già un profilo media');
    const [p] = await q(`UPDATE media_profiles SET user_id = $2, status = 'active' WHERE id = $1 AND user_id IS NULL RETURNING id`, [c.media_profile_id, c.user_id]);
    if (!p) throw new Error('Profilo media già collegato a un altro account');
    return c;
  }),

  rejectMediaClaim: (id) =>
    one(`UPDATE media_claims SET status = 'rejected', decided_at = NOW() WHERE id = $1 AND status = 'pending' RETURNING *`, [id]),

  // Admin
  getAllUsers: async () => {
    const users = await all(`SELECT id, email, role, display_name, created_at, last_login FROM users ORDER BY created_at DESC`);
    if (!users.length) return users;
    // Recupera separatamente team_profiles/athlete_profiles/family_links (invece
    // di un JOIN unico) per evitare la moltiplicazione delle righe quando uno
    // stesso utente ha più record collegati in tabelle diverse.
    const [teamRows, athleteRows, familyRows] = await Promise.all([
      all(`SELECT user_id, team_id, team_name, status FROM team_profiles`),
      all(`SELECT user_id, atleta_id, first_name, last_name, status FROM athlete_profiles`),
      all(`SELECT user_id, linked_atleta_id, relation, status FROM family_links`),
    ]);
    const byUser = (rows) => { const m = {}; for (const r of rows) (m[r.user_id] = m[r.user_id] || []).push(r); return m; };
    const teamsByUser = byUser(teamRows), athletesByUser = byUser(athleteRows), familyByUser = byUser(familyRows);
    return users.map(u => ({
      ...u,
      team_links: teamsByUser[u.id] || [],
      athlete_links: athletesByUser[u.id] || [],
      family_links: familyByUser[u.id] || [],
    }));
  },

  // Richieste in attesa con ciò che serve a decidere: ruolo, email verificata e quanti
  // altri account chiedono (o hanno già) la stessa scheda.
  getPendingProfiles: () =>
    all(`
      SELECT * FROM (
        SELECT 'athlete' as type, ap.id, ap.user_id, ap.atleta_id,
               (COALESCE(ap.first_name, '') || ' ' || COALESCE(ap.last_name, '')) as name,
               ap.fci_code, ap.status, ap.created_at, u.email, u.role, u.display_name,
               (u.email_verificata_il IS NOT NULL) AS email_verificata,
               (SELECT COUNT(*)::int FROM athlete_profiles x WHERE x.atleta_id = ap.atleta_id AND x.id <> ap.id AND x.status IN ('active','pending')) AS altri,
               EXISTS (SELECT 1 FROM manual_athletes m WHERE m.atleta_id = ap.atleta_id AND m.in_attesa) AS atleta_nuovo
        FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id
        WHERE ap.status = 'pending'
        UNION ALL
        SELECT 'team' as type, tp.id, tp.user_id, tp.team_id, tp.team_name as name,
               NULL as fci_code, tp.status, tp.created_at, u.email, u.role, u.display_name,
               (u.email_verificata_il IS NOT NULL),
               (SELECT COUNT(*)::int FROM team_profiles x WHERE x.team_id = tp.team_id AND x.id <> tp.id AND x.status IN ('active','pending')),
               FALSE
        FROM team_profiles tp JOIN users u ON u.id = tp.user_id
        WHERE tp.status = 'pending'
        UNION ALL
        SELECT 'family' as type, fl.id, fl.user_id, fl.linked_atleta_id as atleta_id,
               fl.relation as name, NULL as fci_code, fl.status, fl.created_at, u.email, u.role, u.display_name,
               (u.email_verificata_il IS NOT NULL),
               (SELECT COUNT(*)::int FROM family_links x WHERE x.linked_atleta_id = fl.linked_atleta_id AND x.id <> fl.id AND x.status IN ('active','pending')),
               FALSE
        FROM family_links fl JOIN users u ON u.id = fl.user_id
        WHERE fl.status = 'pending'
        UNION ALL
        SELECT 'media' as type, mp.id, mp.user_id, NULL as atleta_id,
               mp.display_name as name, NULL as fci_code, mp.status, mp.created_at, u.email, u.role, u.display_name,
               (u.email_verificata_il IS NOT NULL), 0, FALSE
        FROM media_profiles mp JOIN users u ON u.id = mp.user_id
        WHERE mp.status = 'pending'
        UNION ALL
        SELECT 'media_claim' as type, c.id, c.user_id, NULL as atleta_id,
               mp.display_name as name, NULL as fci_code, c.status, c.created_at, u.email, u.role, u.display_name,
               (u.email_verificata_il IS NOT NULL),
               (SELECT COUNT(*)::int FROM media_claims x WHERE x.media_profile_id = c.media_profile_id AND x.id <> c.id AND x.status = 'pending'),
               FALSE
        FROM media_claims c JOIN users u ON u.id = c.user_id JOIN media_profiles mp ON mp.id = c.media_profile_id
        WHERE c.status = 'pending'
      ) sub ORDER BY created_at DESC
    `),

  // Entity overrides
  setEntityOverride: ({ entity_type, entity_id, field, new_value, edited_by }) =>
    run(
      `INSERT INTO entity_overrides (entity_type, entity_id, field, new_value, edited_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (entity_type, entity_id, field) DO UPDATE
         SET new_value = $4, edited_by = $5, created_at = NOW()`,
      [entity_type, entity_id, field, new_value, edited_by]
    ),

  getEntityOverrides: (entity_type, entity_id) =>
    all(`SELECT field, new_value FROM entity_overrides WHERE entity_type = $1 AND entity_id = $2`,
        [entity_type, entity_id]),

  getAllEntityOverrides: () =>
    all(`SELECT * FROM entity_overrides ORDER BY created_at DESC`),

  deleteEntityOverrideField: (entity_type, entity_id, field) =>
    run(`DELETE FROM entity_overrides WHERE entity_type = $1 AND entity_id = $2 AND field = $3`,
        [entity_type, entity_id, field]),

  // Registro modifiche profilo (vedi migrazione profile_changes)
  logProfileChange: ({ user_id, role, kind, entity_type, entity_id, label, field, old_value, new_value }) =>
    run(
      `INSERT INTO profile_changes (user_id, role, kind, entity_type, entity_id, label, field, old_value, new_value)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [user_id || null, role || null, kind, entity_type || null, entity_id || null, label || null, field || null,
       old_value == null ? null : String(old_value), new_value == null ? null : String(new_value)]
    ),
  getProfileChanges: (status, limit) =>
    all(
      `SELECT c.*, u.email, u.display_name FROM profile_changes c
         LEFT JOIN users u ON u.id = c.user_id
        ${status ? 'WHERE c.status = $1' : ''}
        ORDER BY c.created_at DESC LIMIT ${status ? '$2' : '$1'}`,
      status ? [status, limit] : [limit]
    ),
  getProfileChange: (id) => one(`SELECT * FROM profile_changes WHERE id = $1`, [id]),
  // Presenza iscritti
  touchPresence: (userId, page) =>
    one(`
      INSERT INTO user_presence (user_id, last_seen, visits, total_seconds, last_page)
      VALUES ($1, NOW(), 1, 0, $2)
      ON CONFLICT (user_id) DO UPDATE SET
        visits = user_presence.visits + (CASE WHEN NOW() - user_presence.last_seen > INTERVAL '30 minutes' THEN 1 ELSE 0 END),
        total_seconds = user_presence.total_seconds + (CASE WHEN NOW() - user_presence.last_seen <= INTERVAL '90 seconds'
                          THEN EXTRACT(EPOCH FROM NOW() - user_presence.last_seen)::int ELSE 0 END),
        last_seen = NOW(),
        last_page = COALESCE($2, user_presence.last_page)
      RETURNING user_id`, [userId, page]),
  logUserPage: async (userId, page, title) => {
    await run(`INSERT INTO user_pages (user_id, page, title) VALUES ($1, $2, $3)`, [userId, page, title]);
    await run(`DELETE FROM user_pages WHERE user_id = $1 AND id NOT IN
               (SELECT id FROM user_pages WHERE user_id = $1 ORDER BY seen_at DESC LIMIT 40)`, [userId]);
  },
  getLastUserPage: (userId) => one(`SELECT page FROM user_pages WHERE user_id = $1 ORDER BY seen_at DESC LIMIT 1`, [userId]),
  getPresenceAll: () => all(`SELECT user_id, last_seen, visits, total_seconds, last_page FROM user_presence`),
  getUserPages: (userId) => all(`SELECT page, title, seen_at FROM user_pages WHERE user_id = $1 ORDER BY seen_at DESC LIMIT 40`, [userId]),
  // Statistiche interne del sito
  recordHit: async ({ hash, page, fonte, device, nuovaSessione }) => {
    const ins = await one(`INSERT INTO visit_hashes (day, h) VALUES ((NOW() AT TIME ZONE 'Europe/Rome')::date, $1) ON CONFLICT DO NOTHING RETURNING h`, [hash]);
    const nv = ins ? 1 : 0, ns = nuovaSessione ? 1 : 0;
    await run(`INSERT INTO site_daily (day, pageviews, visitatori, sessioni) VALUES ((NOW() AT TIME ZONE 'Europe/Rome')::date, 1, $1::int, $2::int)
               ON CONFLICT (day) DO UPDATE SET pageviews = site_daily.pageviews + 1,
                 visitatori = site_daily.visitatori + $1::int, sessioni = site_daily.sessioni + $2::int`, [nv, ns]);
    await run(`INSERT INTO page_daily (day, page, n) VALUES ((NOW() AT TIME ZONE 'Europe/Rome')::date, $1, 1)
               ON CONFLICT (day, page) DO UPDATE SET n = page_daily.n + 1`, [page]);
    if (ns) {
      await run(`INSERT INTO dim_daily (day, dim, val, n) VALUES ((NOW() AT TIME ZONE 'Europe/Rome')::date, 'fonte', $1, 1)
                 ON CONFLICT (day, dim, val) DO UPDATE SET n = dim_daily.n + 1`, [fonte]);
      await run(`INSERT INTO dim_daily (day, dim, val, n) VALUES ((NOW() AT TIME ZONE 'Europe/Rome')::date, 'dispositivo', $1, 1)
                 ON CONFLICT (day, dim, val) DO UPDATE SET n = dim_daily.n + 1`, [device]);
    }
    if (Math.random() < 0.01) await run(`DELETE FROM visit_hashes WHERE day < (NOW() AT TIME ZONE 'Europe/Rome')::date - 1`).catch(() => {});
  },
  getAnalytics: async (days) => {
    const d = Math.max(1, Math.min(730, parseInt(days, 10) || 30));
    const [giorni, pagine, dims, iscritti, ruoli, primo, totUtenti] = await Promise.all([
      all(`SELECT to_char(day, 'YYYY-MM-DD') AS day, pageviews, visitatori, sessioni FROM site_daily WHERE day > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int ORDER BY day`, [d]),
      all(`SELECT page, SUM(n)::int AS n FROM page_daily WHERE day > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int GROUP BY page ORDER BY n DESC LIMIT 30`, [d]),
      all(`SELECT dim, val, SUM(n)::int AS n FROM dim_daily WHERE day > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int GROUP BY dim, val ORDER BY n DESC`, [d]),
      all(`SELECT to_char((created_at AT TIME ZONE 'Europe/Rome')::date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS n FROM users
           WHERE (created_at AT TIME ZONE 'Europe/Rome')::date > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int GROUP BY 1 ORDER BY 1`, [d]),
      all(`SELECT role, COUNT(*)::int AS n FROM users WHERE (created_at AT TIME ZONE 'Europe/Rome')::date > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int GROUP BY role ORDER BY n DESC`, [d]),
      one(`SELECT to_char(MIN(day), 'YYYY-MM-DD') AS da FROM site_daily`),
      one(`SELECT COUNT(*)::int AS n FROM users`),
    ]);
    const [sg, sp, sf] = await Promise.all([
      all(`SELECT key AS day, a AS pageviews, b AS visitatori FROM ga_storico WHERE kind = 'giorno' AND key::date > (NOW() AT TIME ZONE 'Europe/Rome')::date - $1::int ORDER BY key`, [d]).catch(() => []),
      all(`SELECT key AS page, a AS n, b AS utenti FROM ga_storico WHERE kind = 'pagina' ORDER BY a DESC LIMIT 25`).catch(() => []),
      all(`SELECT key AS val, a AS n FROM ga_storico WHERE kind = 'fonte' ORDER BY a DESC`).catch(() => []),
    ]);
    return { giorni, pagine, dims, iscritti, ruoli, da: primo && primo.da, iscritti_totali: totUtenti ? totUtenti.n : 0,
             storico: { giorni: sg, pagine: sp, fonti: sf } };
  },
  importGaStorico: async (rows) => {
    for (const r of rows) {
      await run(`INSERT INTO ga_storico (kind, key, a, b) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (kind, key) DO UPDATE SET a = EXCLUDED.a, b = EXCLUDED.b`, [r.kind, r.key, r.a | 0, r.b | 0]);
    }
  },
  // Imbuto iscrizione
  trackFunnelEvent: (event) =>
    run(`INSERT INTO funnel_events (day, event, n) VALUES (CURRENT_DATE, $1, 1)
         ON CONFLICT (day, event) DO UPDATE SET n = funnel_events.n + 1`, [event]),
  getFunnel: (days) =>
    all(`SELECT event, SUM(n)::int AS n FROM funnel_events WHERE day > CURRENT_DATE - $1::int GROUP BY event`, [days]),
  countUsersSince: (days) =>
    one(`SELECT COUNT(*)::int AS n FROM users WHERE role <> 'admin' AND created_at > NOW() - ($1::int * INTERVAL '1 day')`, [days]),
  // Per la barra di completamento nella lista utenti
  getPhotoOverrideKeys: () =>
    all(`SELECT entity_type, entity_id FROM entity_overrides WHERE field = 'photo_url' AND COALESCE(new_value, '') <> ''`),
  // solo le schede indicate (la lista utenti ne ha poche): prima si leggevano le foto di tutto il sito
  getPhotoOverrideKeysFor: (ids) => (ids && ids.length
    ? all(`SELECT entity_type, entity_id FROM entity_overrides WHERE field = 'photo_url' AND COALESCE(new_value, '') <> '' AND entity_id = ANY($1)`, [ids])
    : Promise.resolve([])),
  getMediaCoverByUser: () =>
    all(`SELECT user_id, cover_url FROM media_profiles`),
  getUserDetailsFilledIds: () =>
    all(`SELECT user_id FROM user_details WHERE COALESCE(bio,'') <> '' OR COALESCE(location,'') <> '' OR COALESCE(instagram,'') <> '' OR COALESCE(website,'') <> '' OR COALESCE(specialty,'') <> '' OR COALESCE(favorite_team,'') <> '' OR COALESCE(favorite_rider,'') <> ''`),
  countProfileChanges: (status) =>
    one(`SELECT COUNT(*)::int AS n FROM profile_changes WHERE status = $1`, [status]),
  setProfileChangeStatus: (id, status, by) =>
    run(`UPDATE profile_changes SET status = $2, reviewed_by = $3, reviewed_at = NOW() WHERE id = $1`, [id, status, by]),

  // Storico squadre — collegamenti team_id anno-per-anno proposti dallo
  // script offline, in attesa di conferma admin (vedi migrazione team_lineage).
  insertTeamLineageCandidate: ({ team_id_from, team_from, season_from, team_id_to, team_to, season_to, common_riders, overlap_ratio, name_similarity }) =>
    run(
      `INSERT INTO team_lineage (team_id_from, team_from, season_from, team_id_to, team_to, season_to, common_riders, overlap_ratio, name_similarity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (team_id_from, team_id_to, season_from, season_to) DO UPDATE
         SET common_riders = $7, overlap_ratio = $8, name_similarity = $9`,
      [team_id_from, team_from, season_from, team_id_to, team_to, season_to, common_riders, overlap_ratio, name_similarity]
    ),

  getTeamLineageByStatus: (status) =>
    all(`SELECT * FROM team_lineage WHERE status = $1 ORDER BY overlap_ratio DESC`, [status]),

  reviewTeamLineage: (id, status, reviewed_by) =>
    run(`UPDATE team_lineage SET status = $2, reviewed_by = $3, reviewed_at = NOW() WHERE id = $1`, [id, status, reviewed_by]),

  // Catena di collegamenti CONFERMATI per un team_id, in entrambe le
  // direzioni (indietro verso i nomi precedenti, avanti verso quelli
  // successivi) — usata per mostrare lo storico completo sulla pagina team.
  getConfirmedTeamLineageChain: (team_id) =>
    all(
      `SELECT * FROM team_lineage WHERE status = 'confirmed' AND (team_id_from = $1 OR team_id_to = $1)`,
      [team_id]
    ),

  // Gara overrides
  setGaraOverride: ({ gara_id, field, old_value, new_value, edited_by }) =>
    run(
      `INSERT INTO gara_overrides (gara_id, field, old_value, new_value, edited_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (gara_id, field) DO UPDATE
         SET new_value = $4, edited_by = $5, created_at = NOW()`,
      [gara_id, field, old_value, new_value, edited_by]
    ),

  getGaraOverrides: (gara_id) =>
    all(`SELECT * FROM gara_overrides WHERE gara_id = $1`, [gara_id]),

  getAllGaraOverrides: () =>
    all(`SELECT * FROM gara_overrides ORDER BY created_at DESC`),

  // Risultato overrides
  setRisultatoOverride: ({ risultato_key, field, old_value, new_value, edited_by }) =>
    run(
      `INSERT INTO risultato_overrides (risultato_key, field, old_value, new_value, edited_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (risultato_key, field) DO UPDATE
         SET new_value = $4, edited_by = $5, created_at = NOW()`,
      [risultato_key, field, old_value, new_value, edited_by]
    ),

  getAllRisultatoOverrides: () =>
    all(`SELECT * FROM risultato_overrides ORDER BY created_at DESC`),

  // Manual results — aggiunti/corretti a mano da un admin (prima dello scraper
  // o per correggere una riga scrapata). UNIQUE(gara_id, posizione, atleta_id):
  // un secondo upsert sullo STESSO corridore alla stessa posizione lo
  // aggiorna (così "aggiungi" e "correggi" usano la stessa via), ma corridori
  // diversi possono condividere la posizione — serve per le gare a squadre,
  // dove più atleti dello stesso team hanno la stessa posizione/risultato.
  upsertManualResult: ({ gara_id, posizione, cognome, nome, atleta_id, team, team_id, tempo,
                          nome_gara, data, categoria, genere, tipo, moltiplicatore,
                          campionato_regionale, campionato_italiano, regione, km, media,
                          punti_base, punti_effettivi, edited_by, disciplina, manual_id }) =>
    one(manual_id ? `
      UPDATE manual_results SET
        posizione = $2, cognome = $3, nome = $4, atleta_id = $5, team = $6, team_id = $7, tempo = $8,
        nome_gara = $9, data = $10, categoria = $11, genere = $12, tipo = $13, moltiplicatore = $14,
        campionato_regionale = $15, campionato_italiano = $16, regione = $17, km = $18, media = $19,
        punti_base = $20, punti_effettivi = $21, edited_by = $22, disciplina = $23, updated_at = NOW()
      WHERE gara_id = $1 AND id = $24
      RETURNING *` :
      `INSERT INTO manual_results
         (gara_id, posizione, cognome, nome, atleta_id, team, team_id, tempo,
          nome_gara, data, categoria, genere, tipo, moltiplicatore,
          campionato_regionale, campionato_italiano, regione, km, media,
          punti_base, punti_effettivi, edited_by, disciplina, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,NOW())
       ON CONFLICT (gara_id, posizione, atleta_id) DO UPDATE SET
         cognome = $3, nome = $4, atleta_id = $5, team = $6, team_id = $7, tempo = $8,
         nome_gara = $9, data = $10, categoria = $11, genere = $12, tipo = $13,
         moltiplicatore = $14, campionato_regionale = $15, campionato_italiano = $16,
         regione = $17, km = $18, media = $19, punti_base = $20, punti_effettivi = $21,
         edited_by = $22, disciplina = $23, updated_at = NOW()
       RETURNING *`,
      [gara_id, posizione, cognome, nome, atleta_id, team, team_id, tempo,
       nome_gara, data, categoria, genere, tipo, moltiplicatore,
       campionato_regionale, campionato_italiano, regione, km, media,
       punti_base, punti_effettivi, edited_by, disciplina === 'ciclocross' ? 'ciclocross' : 'strada', ...(manual_id ? [manual_id] : [])]
    ),

  getManualResults: (gara_id) =>
    all(`SELECT * FROM manual_results WHERE gara_id = $1 ORDER BY posizione`, [gara_id]),

  // solo strada; se la colonna disciplina mancasse (migrazione non riuscita) si legge come prima, tutto strada
  getAllManualResults: async () => senzaSuperate(await
    all(`SELECT * FROM manual_results WHERE COALESCE(disciplina, 'strada') <> 'ciclocross' ORDER BY gara_id, posizione`)
      .catch(e => { if (/disciplina/.test(e.message || '')) return all(`SELECT * FROM manual_results ORDER BY gara_id, posizione`); throw e; })),

  // solo i campi che servono per unire le righe ai dati del ciclocross (la rotta e pubblica)
  getCxManualResults: () =>
    all(`SELECT id, gara_id, posizione, cognome, nome, atleta_id, team, tempo, updated_at FROM manual_results WHERE disciplina = 'ciclocross' ORDER BY gara_id, posizione`),

  // ordine d'arrivo reinserito: in quella posizione resta solo la riga nuova (le righe della stessa gara e posizione salvate piu
  // di 10 minuti prima si tolgono; quelle dello stesso invio restano, per gli ex aequo)
  deleteOlderManualAtPosition: (garaId, posizione, keepId) =>
    all(`DELETE FROM manual_results WHERE gara_id = $1 AND posizione = $2 AND id <> $3 AND updated_at < NOW() - INTERVAL '10 minutes' RETURNING id`, [garaId, posizione, keepId]),

  deleteManualResult: (id) =>
    run(`DELETE FROM manual_results WHERE id = $1`, [id]),

  deleteManualArrival: (garaId, ids) =>
    all(`DELETE FROM manual_results WHERE gara_id = $1 AND id = ANY($2::integer[]) RETURNING id`, [garaId, ids]),

  // Race photos
  insertRacePhoto: ({ gara_id, user_id, display_name, filename, caption, photographer, status, atleta_ids }) =>
    run(
      `INSERT INTO race_photos (gara_id, user_id, display_name, filename, caption, photographer, status, atleta_ids)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [gara_id, user_id, display_name, filename, caption, photographer, status, atleta_ids || '']
    ),

  // stagione: race_photos non ha una colonna "anno" propria — per le gare
  // NATIVE l'anno si legge dal gara_id stesso (data incorporata), ma per le
  // gare STORICHE ciclismo.info il gara_id è un identificativo sintetico
  // "CIC_<numero>" senza data. Senza questa colonna, il frontend (che
  // filtra le foto per anno leggendo una data dal gara_id) non trovava mai
  // un anno per queste foto e le mostrava sotto QUALSIASI stagione, di
  // fatto sempre quella caricata di default (bug reale: una foto caricata
  // per una gara del 2008 appariva sotto il 2026). Recuperata qui con un
  // JOIN sulla stessa gara in ciclismo_results (stesso numero incorporato
  // nell'URL originale), niente da cambiare lato frontend oltre a leggerla.
  // La stagione si legge da cic_races (indice sull'id) invece di cercare l'indirizzo con una espressione regolare in tutta ciclismo_results:
  // 9.000 chiamate da 7 secondi l'una avevano saturato il database (20/10/2026).
  getApprovedRacePhotos: (gara_id) =>
    all(`SELECT rp.*, cr.stagione AS ciclismo_stagione FROM race_photos rp
         LEFT JOIN cic_races cr ON rp.gara_id LIKE 'CIC\\_%' ESCAPE '\\' AND cr.id = substring(rp.gara_id from 5)
         WHERE rp.gara_id = $1 AND rp.status = 'approved' ORDER BY rp.created_at DESC`,
        [gara_id]),

  getAllApprovedRacePhotos: () =>
    all(`SELECT rp.*, cr.stagione AS ciclismo_stagione FROM race_photos rp
         LEFT JOIN cic_races cr ON rp.gara_id LIKE 'CIC\\_%' ESCAPE '\\' AND cr.id = substring(rp.gara_id from 5)
         WHERE rp.status = 'approved' ORDER BY rp.created_at DESC`),

  getPendingRacePhotos: () =>
    all(`SELECT rp.*, u.email FROM race_photos rp
         JOIN users u ON rp.user_id = u.id
         WHERE rp.status = 'pending' ORDER BY rp.created_at DESC`),

  // Foto caricate a mano su una gara (race_photos, es. dal pannello admin)
  // taggate a un atleta — vivono in una tabella SEPARATA da
  // ciclismo_gara_media, quindi il profilo atleta (che leggeva solo
  // quest'ultima) non le mostrava mai anche quando erano presenti e
  // correttamente taggate sulla pagina della gara stessa (segnalato
  // dall'utente: "c'è una foto ma non appare nel profilo del corridore").
  // atleta_ids è una stringa CSV ("ID1,ID2"). strpos cerca l'id letterale
  // tra due virgole per riconoscere il tag completo. Il JOIN recupera nome/data/stagione/posizione della gara dallo
  // stesso numero ciclismo.info incorporato in gara_id (CIC_<numero>),
  // filtrando sul risultato di QUESTO atleta per una posizione corretta.
  getRacePhotosForAthlete: (atletaId) =>
    all(`SELECT rp.id, rp.filename, rp.caption, rp.photographer, rp.gara_id, rp.created_at,
                cr.nome_gara, cr.data, cr.stagione, cr.categoria, cr.gara_ciclismo_url, cr.posizione
         FROM race_photos rp
         LEFT JOIN LATERAL (
           SELECT nome_gara, data, stagione, categoria, gara_ciclismo_url, posizione
           FROM ciclismo_results
           WHERE rp.gara_id LIKE 'CIC\\_%' ESCAPE '\\'
             AND atleta_id = $1
             AND gara_ciclismo_url ~ ('_' || substring(rp.gara_id from 5) || '_[0-9]{4}_[0-9]{2}_[0-9]{2}_')
           LIMIT 1
         ) cr ON true
         WHERE rp.status = 'approved'
           AND strpos(',' || rp.atleta_ids || ',', ',' || $1 || ',') > 0
         ORDER BY rp.created_at DESC`,
      [atletaId]),

  approveRacePhoto: (id) =>
    run(`UPDATE race_photos SET status = 'approved' WHERE id = $1`, [id]),

  rejectRacePhoto: (id) =>
    run(`UPDATE race_photos SET status = 'rejected' WHERE id = $1`, [id]),

  getRacePhotoById: (id) =>
    one(`SELECT * FROM race_photos WHERE id = $1`, [id]),

  updateRacePhoto: ({ id, caption, photographer }) =>
    run(`UPDATE race_photos SET caption = $1, photographer = $2 WHERE id = $3`,
        [caption, photographer, id]),

  updateRacePhotoGara: (id, gara_id) =>
    run(`UPDATE race_photos SET gara_id = $1 WHERE id = $2`, [gara_id, id]),

  setRacePhotoTags: (id, atleta_ids) =>
    run(`UPDATE race_photos SET atleta_ids = $1 WHERE id = $2`, [atleta_ids || '', id]),

  deleteRacePhoto: (id) =>
    run(`DELETE FROM race_photos WHERE id = $1`, [id]),

  // ── Media profiles ────────────────────────────────────────────────────────────

  createMediaProfile: async ({ user_id, display_name, bio, website, instagram, facebook, media_type }) => {
    const slug = await _uniqueSlug(display_name);
    return one(
      `INSERT INTO media_profiles (user_id, display_name, bio, website, instagram, facebook, media_type, slug)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [user_id, display_name, bio || '', website || '', instagram || '', facebook || '', media_type || 'foto', slug]
    );
  },

  getMediaProfileByUser: (user_id) =>
    one(`SELECT * FROM media_profiles WHERE user_id = $1`, [user_id]),

  // Accetta sia l'ID numerico (retrocompatibile con i vecchi link) sia lo
  // slug leggibile (es. "dnf-podcast") — un link condiviso funziona in
  // entrambe le forme.
  getMediaProfileById: (id) =>
    /^\d+$/.test(String(id))
      ? one(`SELECT * FROM media_profiles WHERE id = $1`, [id])
      : one(`SELECT * FROM media_profiles WHERE slug = $1`, [id]),

  getApprovedMediaProfiles: () =>
    all(`SELECT id, slug, display_name, bio, website, instagram, facebook, cover_url, media_type, created_at
         FROM media_profiles WHERE status = 'active' ORDER BY display_name`),

  // Ogni profilo con almeno un video pubblicato compare come "creator" —
  // sia i creator registrati da un utente, sia i canali importati in blocco
  // (senza utente, come i profili fotografo scrapati, ma questi ultimi non
  // hanno mai video quindi restano fuori naturalmente) — usato per la
  // striscia avatar nella tab "Creator" della sezione Media.
  getVideoCreatorProfiles: () =>
    all(`SELECT DISTINCT p.id, p.slug, p.display_name, p.cover_url, p.media_type
         FROM media_profiles p
         JOIN media_videos v ON v.media_profile_id = p.id
         WHERE p.status = 'active'
         ORDER BY p.display_name`),

  // Profili media scrapati e non ancora rivendicati da un utente
  getUnclaimedMediaProfiles: () =>
    all(`SELECT id, slug, display_name, bio, website, instagram, facebook, cover_url, media_type, status
         FROM media_profiles WHERE user_id IS NULL ORDER BY display_name`),

  // Rivendica un profilo libero collegandolo a un utente (va approvato dall'admin)
  // Collegamento diretto (nov 2026): niente conferma dell'admin. Se il profilo e' gia' di
  // un altro utente la UPDATE non trova righe e il server avvisa l'admin (vedi notifyProfileContention).
  claimMediaProfile: (id, user_id) =>
    one(`UPDATE media_profiles SET user_id = $2, status = 'active'
         WHERE id = $1 AND user_id IS NULL RETURNING *`, [id, user_id]),

  getMediaProfileOwner: (id) =>
    one(`SELECT mp.id, mp.display_name, mp.user_id, u.display_name AS owner_name
         FROM media_profiles mp LEFT JOIN users u ON u.id = mp.user_id WHERE mp.id = $1`, [id]),

  // Chi ha gia' il collegamento attivo a questo atleta / squadra (altri utenti oltre a quello che chiede)
  getActiveAthleteOwners: (atleta_id, except_user) =>
    all(`SELECT ap.user_id, u.display_name FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id
         WHERE ap.atleta_id = $1 AND ap.status = 'active' AND ap.user_id <> $2`, [atleta_id, except_user]),

  getActiveTeamOwners: (team_id, except_user) =>
    all(`SELECT tp.user_id, u.display_name FROM team_profiles tp JOIN users u ON u.id = tp.user_id
         WHERE tp.team_id = $1 AND tp.status = 'active' AND tp.user_id <> $2`, [team_id, except_user]),

  updateMediaProfileCover: (id, cover_url) =>
    run(`UPDATE media_profiles SET cover_url = $2 WHERE id = $1`, [id, cover_url]),

  approveMediaProfile: (id) =>
    one(`UPDATE media_profiles SET status = 'active' WHERE id = $1 RETURNING id`, [id]),

  rejectMediaProfile: (id) =>
    one(`UPDATE media_profiles SET status = 'rejected' WHERE id = $1 RETURNING id`, [id]),

  updateMediaProfile: ({ id, display_name, bio, website, instagram, facebook, media_type }) =>
    run(`UPDATE media_profiles SET display_name=$2, bio=$3, website=$4, instagram=$5, facebook=$6, media_type=$7 WHERE id=$1`,
        [id, display_name, bio || '', website || '', instagram || '', facebook || '', media_type || 'foto']),

  // ── Media videos (Media Video: link esterno o file caricato) ───────────────────

  createMediaVideo: ({ media_profile_id, gara_id, palinsesto, title, description, source_type, url, filename, thumbnail_url, published_at, series, is_live, scheduled_start }) =>
    one(
      `INSERT INTO media_videos (media_profile_id, gara_id, palinsesto, title, description, source_type, url, filename, thumbnail_url, published_at, series, is_live, scheduled_start)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [media_profile_id, gara_id || null, palinsesto || 'vlog', title, description || '', source_type || 'link', url || null, filename || null, thumbnail_url || '', published_at || null, series || null, !!is_live, scheduled_start || null]
    ),

  getMediaVideo: (id) =>
    one(`SELECT * FROM media_videos WHERE id = $1`, [id]),

  // Dirette dei creator attualmente in corso (non ancora segnate concluse) —
  // usato per il badge "🔴 diretta" sui cerchietti Creator e sul profilo.
  getLiveMediaVideosNow: () =>
    all(`SELECT v.id, v.url, v.title, v.media_profile_id, v.scheduled_start, p.display_name, p.cover_url
         FROM media_videos v JOIN media_profiles p ON p.id = v.media_profile_id
         WHERE v.is_live = true AND v.live_ended = false AND p.status = 'active'
         ORDER BY v.published_at DESC NULLS LAST`),

  markMediaVideoLiveEnded: (id) =>
    run(`UPDATE media_videos SET live_ended = true WHERE id = $1`, [id]),

  getMediaVideosByProfile: (media_profile_id) =>
    all(`SELECT * FROM media_videos WHERE media_profile_id = $1 ORDER BY COALESCE(published_at, created_at) DESC`, [media_profile_id]),

  getMediaVideosByGara: (gara_id) =>
    all(`SELECT v.*, p.display_name, p.instagram, p.cover_url AS profile_cover_url
         FROM media_videos v JOIN media_profiles p ON p.id = v.media_profile_id
         WHERE v.gara_id = $1 AND p.status = 'active' ORDER BY COALESCE(v.published_at, v.created_at) DESC`, [gara_id]),

  // Elenco pubblico (sezione Media → Creator), filtrabile per palinsesto
  getAllMediaVideos: (palinsesto) =>
    palinsesto
      ? all(`SELECT v.*, p.display_name, p.instagram, p.cover_url AS profile_cover_url
             FROM media_videos v JOIN media_profiles p ON p.id = v.media_profile_id
             WHERE p.status = 'active' AND v.palinsesto = $1 ORDER BY COALESCE(v.published_at, v.created_at) DESC LIMIT 200`, [palinsesto])
      : all(`SELECT v.*, p.display_name, p.instagram, p.cover_url AS profile_cover_url
             FROM media_videos v JOIN media_profiles p ON p.id = v.media_profile_id
             WHERE p.status = 'active' ORDER BY COALESCE(v.published_at, v.created_at) DESC LIMIT 200`),

  updateMediaVideo: ({ id, gara_id, palinsesto, title, description }) =>
    run(`UPDATE media_videos SET gara_id=$2, palinsesto=$3, title=$4, description=$5 WHERE id=$1`,
        [id, gara_id || null, palinsesto || 'vlog', title, description || '']),

  deleteMediaVideo: (id) =>
    run(`DELETE FROM media_videos WHERE id = $1`, [id]),

  incrementMediaVideoView: (id) =>
    run(`UPDATE media_videos SET views = views + 1 WHERE id = $1`, [id]),

  // Contatore visto per i video del sistema esistente (non hanno un ID DB,
  // si tracciano per chiave testuale — vedi migrazione video_views).
  incrementLegacyVideoView: (videoKey) =>
    run(`INSERT INTO video_views (video_key, views, updated_at) VALUES ($1, 1, NOW())
         ON CONFLICT (video_key) DO UPDATE SET views = video_views.views + 1, updated_at = NOW()`,
        [videoKey]),

  getAllLegacyVideoViews: () =>
    all(`SELECT video_key, views FROM video_views`),

  // ── Media albums ──────────────────────────────────────────────────────────────

  createMediaAlbum: ({ media_profile_id, gara_id, title, description }) =>
    one(
      `INSERT INTO media_albums (media_profile_id, gara_id, title, description)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [media_profile_id, gara_id || null, title, description || '']
    ),

  getMediaAlbumsByProfile: (media_profile_id) =>
    all(`
      SELECT ma.*,
             COUNT(mp.id)::int AS photo_count,
             (SELECT mp2.filename FROM media_photos mp2 WHERE mp2.album_id = ma.id ORDER BY mp2.ord, mp2.id LIMIT 1) AS first_filename,
             (SELECT mp2.ext_url  FROM media_photos mp2 WHERE mp2.album_id = ma.id ORDER BY mp2.ord, mp2.id LIMIT 1) AS first_ext_url
      FROM media_albums ma
      LEFT JOIN media_photos mp ON mp.album_id = ma.id
      WHERE ma.media_profile_id = $1
      GROUP BY ma.id ORDER BY ma.created_at DESC`,
      [media_profile_id]
    ),

  getMediaAlbumsByGara: (gara_id) =>
    all(`
      SELECT ma.*,
             pr.display_name AS photographer_name, pr.id AS profile_id,
             COUNT(mp.id)::int AS photo_count,
             (SELECT mp2.filename FROM media_photos mp2 WHERE mp2.album_id = ma.id ORDER BY mp2.ord, mp2.id LIMIT 1) AS first_filename,
             (SELECT mp2.ext_url  FROM media_photos mp2 WHERE mp2.album_id = ma.id ORDER BY mp2.ord, mp2.id LIMIT 1) AS first_ext_url
      FROM media_albums ma
      JOIN media_profiles pr ON pr.id = ma.media_profile_id
      LEFT JOIN media_photos mp ON mp.album_id = ma.id
      WHERE ma.gara_id = $1 AND pr.status = 'active'
      GROUP BY ma.id, pr.display_name, pr.id ORDER BY ma.created_at DESC`,
      [gara_id]
    ),

  getMediaAlbum: (id) =>
    one(`
      SELECT ma.*, pr.display_name AS photographer_name, pr.instagram, pr.website, pr.id AS profile_id, pr.status AS profile_status
      FROM media_albums ma
      JOIN media_profiles pr ON pr.id = ma.media_profile_id
      WHERE ma.id = $1`, [id]),

  updateMediaAlbum: ({ id, title, gara_id, description }) =>
    run(`UPDATE media_albums SET title=$2, gara_id=$3, description=$4 WHERE id=$1`,
        [id, title, gara_id || null, description || '']),

  deleteMediaAlbum: (id) =>
    run(`DELETE FROM media_albums WHERE id = $1`, [id]),

  // ── Media photos ──────────────────────────────────────────────────────────────

  addMediaPhoto: ({ album_id, filename, ext_url, caption, ord }) =>
    one(
      `INSERT INTO media_photos (album_id, filename, ext_url, caption, ord)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [album_id, filename || null, ext_url || null, caption || '', ord || 0]
    ),

  getMediaPhotosByAlbum: (album_id) =>
    all(`SELECT * FROM media_photos WHERE album_id = $1 ORDER BY ord, id`, [album_id]),

  getMediaPhotoById: (id) =>
    one(`SELECT * FROM media_photos WHERE id = $1`, [id]),

  deleteMediaPhoto: (id) =>
    one(`DELETE FROM media_photos WHERE id = $1 RETURNING filename, ext_url`, [id]),

  countMediaPhotosByProfile: (media_profile_id) =>
    one(`SELECT COUNT(mp.id)::int AS total FROM media_photos mp
         JOIN media_albums ma ON ma.id = mp.album_id
         WHERE ma.media_profile_id = $1`, [media_profile_id]),

  // ── Purchase requests ─────────────────────────────────────────────────────────
  createPurchaseRequest: ({ media_photo_id, requester_id, message }) =>
    one(
      `INSERT INTO media_purchase_requests (media_photo_id, requester_id, message)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING *`,
      [media_photo_id, requester_id, message || '']
    ),

  getPurchaseRequestsForPhotographer: (media_profile_id) =>
    all(`
      SELECT mpr.*, mp.filename, mp.ext_url, u.display_name AS requester_name, u.email AS requester_email,
             ma.title AS album_title, ma.gara_id
      FROM media_purchase_requests mpr
      JOIN media_photos mp ON mp.id = mpr.media_photo_id
      JOIN media_albums ma ON ma.id = mp.album_id
      JOIN users u ON u.id = mpr.requester_id
      WHERE ma.media_profile_id = $1
      ORDER BY mpr.created_at DESC`, [media_profile_id]),

  // ── Athlete shares ────────────────────────────────────────────────────────────
  createAthleteShare: ({ media_photo_id, athlete_profile_id, user_id }) =>
    run(
      `INSERT INTO media_athlete_shares (media_photo_id, athlete_profile_id, user_id)
       VALUES ($1, $2, $3) ON CONFLICT (media_photo_id, user_id) DO NOTHING`,
      [media_photo_id, athlete_profile_id || null, user_id]
    ),

  getAthleteSharedPhotos: (athlete_profile_id) =>
    all(`
      SELECT mp.*, mp2.display_name AS photographer_name, mp2.id AS profile_id,
             mas.created_at AS shared_at
      FROM media_athlete_shares mas
      JOIN media_photos mp ON mp.id = mas.media_photo_id
      JOIN media_albums ma ON ma.id = mp.album_id
      JOIN media_profiles mp2 ON mp2.id = ma.media_profile_id
      WHERE mas.athlete_profile_id = $1
      ORDER BY mas.created_at DESC
      LIMIT 30`, [athlete_profile_id]),

  // ── Notifications ─────────────────────────────────────────────────────────────
  createNotification: ({ user_id, type = 'info', title, body = '', data = {} }) =>
    one(
      `INSERT INTO notifications (user_id, type, title, body, data) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [user_id, type, title, body, JSON.stringify(data)]
    ),

  getNotificationsForUser: (user_id, limit = 50) =>
    all(`SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2`, [user_id, limit]),

  countUnreadNotifications: (user_id) =>
    one(`SELECT COUNT(*)::int AS count FROM notifications WHERE user_id=$1 AND read=false`, [user_id]),

  markNotificationRead: (id, user_id) =>
    run(`UPDATE notifications SET read=true WHERE id=$1 AND user_id=$2`, [id, user_id]),

  markAllNotificationsRead: (user_id) =>
    run(`UPDATE notifications SET read=true WHERE user_id=$1`, [user_id]),

  deleteNotification: (id, user_id) =>
    run(`DELETE FROM notifications WHERE id=$1 AND user_id=$2`, [id, user_id]),

  // ── Messaging ─────────────────────────────────────────────────────────────────
  // Crea o recupera una conversazione tra due utenti (user_a sempre < user_b)
  getOrCreateConversation: async (uid1, uid2) => {
    const a = Math.min(uid1, uid2);
    const b = Math.max(uid1, uid2);
    const existing = await one(`SELECT * FROM conversations WHERE user_a=$1 AND user_b=$2`, [a, b]);
    if (existing) return existing;
    return one(`INSERT INTO conversations (user_a, user_b) VALUES ($1,$2) RETURNING *`, [a, b]);
  },

  getConversationById: (id) =>
    one(`SELECT * FROM conversations WHERE id=$1`, [id]),

  // Lista conversazioni di un utente, con info sull'altro utente e conteggio non letti
  getConversationsForUser: (user_id) =>
    all(`
      SELECT c.*,
             CASE WHEN c.user_a=$1 THEN c.user_b ELSE c.user_a END AS other_user_id,
             u.display_name  AS other_display_name,
             u.role          AS other_role,
             (SELECT COUNT(*)::int FROM messages m
              WHERE m.conversation_id=c.id AND m.sender_id != $1 AND m.read=false) AS unread_count
      FROM conversations c
      JOIN users u ON u.id = CASE WHEN c.user_a=$1 THEN c.user_b ELSE c.user_a END
      WHERE c.user_a=$1 OR c.user_b=$1
      ORDER BY c.last_at DESC NULLS LAST`, [user_id]),

  // Messaggi di una conversazione (ultimi 100)
  getMessages: (conversation_id, limit = 100) =>
    all(`
      SELECT m.*, u.display_name AS sender_name, u.role AS sender_role
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id=$1
      ORDER BY m.created_at ASC
      LIMIT $2`, [conversation_id, limit]),

  sendMessage: async (conversation_id, sender_id, body) => {
    const msg = await one(
      `INSERT INTO messages (conversation_id, sender_id, body) VALUES ($1,$2,$3) RETURNING *`,
      [conversation_id, sender_id, body]
    );
    await run(
      `UPDATE conversations SET last_msg=$1, last_at=NOW() WHERE id=$2`,
      [body.slice(0, 120), conversation_id]
    );
    return msg;
  },

  markConversationRead: (conversation_id, reader_id) =>
    run(`UPDATE messages SET read=true WHERE conversation_id=$1 AND sender_id != $2`, [conversation_id, reader_id]),

  countUnreadMessages: (user_id) =>
    one(`
      SELECT COUNT(*)::int AS count
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.user_a=$1 OR c.user_b=$1)
        AND m.sender_id != $1
        AND m.read = false`, [user_id]),

  // Lookup utente da atleta_id o team profile id (per il bottone "Scrivi")
  getUserByAtletaId: (atleta_id) =>
    one(`SELECT u.id, u.display_name, u.role FROM users u JOIN athlete_profiles ap ON ap.user_id=u.id WHERE ap.atleta_id=$1 AND ap.status='active' LIMIT 1`, [atleta_id]),

  getUserByTeamProfileId: (team_profile_id) =>
    one(`SELECT u.id, u.display_name, u.role FROM users u JOIN team_profiles tp ON tp.user_id=u.id WHERE tp.id=$1 AND tp.status='active' LIMIT 1`, [team_profile_id]),

  // ── Regole dei messaggi (09/12/2026) ─────────────────────────────────────────
  // Età di un utente: anni di nascita conosciuti (scheda atleta collegata, profilo personale,
  // anagrafica dell'atleta) e se ha un atleta collegato. Il calcolo «minore sì/no» è in server.js.
  etaUtente: async (user_id) => {
    const r = await one(`
      SELECT
        COALESCE((SELECT array_agg(ap.birth_year) FROM athlete_profiles ap
                  WHERE ap.user_id=$1 AND ap.status IN ('active','pending') AND ap.birth_year IS NOT NULL), '{}') AS anni_profilo,
        (SELECT NULLIF(substring(ud.birth_year from '(\\d{4})'), '')::int FROM user_details ud WHERE ud.user_id=$1) AS anno_personale,
        COALESCE((SELECT array_agg(ap.atleta_id) FROM athlete_profiles ap
                  WHERE ap.user_id=$1 AND ap.status IN ('active','pending') AND ap.atleta_id IS NOT NULL), '{}') AS atleti`, [user_id]);
    const anni = [...(r?.anni_profilo || []), r?.anno_personale].map(Number).filter(Boolean);
    const atleti = r?.atleti || [];
    if (atleti.length) {
      // l'anagrafica degli atleti può mancare (database di prova): in quel caso si va avanti senza
      const a = await all(`SELECT substring(data_nascita::text from '(\\d{4})')::int AS anno FROM ciclismo_athletes
                           WHERE atleta_id = ANY($1) AND data_nascita IS NOT NULL`, [atleti]).catch(() => []);
      a.forEach(x => { if (x.anno) anni.push(Number(x.anno)); });
    }
    return { anni, atleta: atleti.length > 0 };
  },

  // Tutto ciò che serve per decidere se `mitt` può scrivere a `dest` (conv = conversazione già aperta, se c'è)
  datiRegoleMessaggi: (mitt, dest, conv) =>
    one(`
      SELECT
        (SELECT role FROM users WHERE id=$1) AS mitt_role,
        (SELECT messaggi_vietati FROM users WHERE id=$1) AS mitt_vietati,
        (SELECT (email_verificata_il IS NOT NULL) FROM users WHERE id=$1) AS mitt_verificata,
        (SELECT role FROM users WHERE id=$2) AS dest_role,
        EXISTS(SELECT 1 FROM users WHERE id=$2) AS dest_esiste,
        EXISTS(SELECT 1 FROM message_blocks WHERE blocker_id=$1 AND blocked_id=$2) AS blocco_da_mitt,
        EXISTS(SELECT 1 FROM message_blocks WHERE blocker_id=$2 AND blocked_id=$1) AS blocco_da_dest,
        EXISTS(SELECT 1 FROM messages WHERE conversation_id=$3 AND sender_id=$2) AS dest_ha_scritto,
        (SELECT COUNT(*)::int FROM messages WHERE sender_id=$1 AND created_at > NOW() - INTERVAL '1 hour') AS msg_ultima_ora,
        (SELECT COUNT(*)::int FROM conversations c
          WHERE (c.user_a=$1 OR c.user_b=$1) AND c.created_at > NOW() - INTERVAL '24 hours'
            AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender_id<>$1)) AS conv_nuove_oggi`,
      [mitt, dest, conv || 0]),

  bloccaUtente:   (blocker_id, blocked_id) => run(`INSERT INTO message_blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [blocker_id, blocked_id]),
  sbloccaUtente:  (blocker_id, blocked_id) => run(`DELETE FROM message_blocks WHERE blocker_id=$1 AND blocked_id=$2`, [blocker_id, blocked_id]),
  bloccatiDa:     (blocker_id) => all(`SELECT blocked_id FROM message_blocks WHERE blocker_id=$1`, [blocker_id]),
  segnalaConversazione: ({ reporter_id, reported_id, conversation_id, message_id, reason }) =>
    one(`INSERT INTO message_reports (reporter_id, reported_id, conversation_id, message_id, reason)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`, [reporter_id, reported_id, conversation_id, message_id || null, reason || '']),
  segnalazioniMessaggi: (status) =>
    all(`SELECT r.*, ur.display_name AS reporter_name, ud.display_name AS reported_name, ud.email AS reported_email,
                ud.messaggi_vietati AS reported_vietati,
                (SELECT COUNT(*)::int FROM message_reports r2 WHERE r2.reported_id=r.reported_id) AS segnalazioni_totali
         FROM message_reports r
         JOIN users ur ON ur.id=r.reporter_id
         JOIN users ud ON ud.id=r.reported_id
         WHERE ($1::text IS NULL OR r.status=$1)
         ORDER BY r.created_at DESC LIMIT 200`, [status || null]),
  chiudiSegnalazione: (id, admin_id, outcome) =>
    one(`UPDATE message_reports SET status='chiusa', closed_by=$2, closed_at=NOW(), outcome=$3 WHERE id=$1 RETURNING *`, [id, admin_id, outcome]),
  impostaMessaggiVietati: (user_id, vietati) =>
    one(`UPDATE users SET messaggi_vietati=$2 WHERE id=$1 RETURNING id, messaggi_vietati`, [user_id, !!vietati]),

  // ── Follow atleti ──────────────────────────────────────────────────────────
  getAtletaFollows:       (user_id)              => all(`SELECT atleta_id FROM athlete_follows WHERE user_id=$1`, [user_id]),
  followAtleta:           (user_id, atleta_id)   => one(`INSERT INTO athlete_follows (user_id, atleta_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [user_id, atleta_id]),
  unfollowAtleta:         (user_id, atleta_id)   => run(`DELETE FROM athlete_follows WHERE user_id=$1 AND atleta_id=$2`, [user_id, atleta_id]),
  getFollowersByAtleta:   (atleta_id)            => all(`SELECT user_id FROM athlete_follows WHERE atleta_id=$1`, [atleta_id]),
  getAllAtletaFollows:     ()                     => all(`SELECT user_id, atleta_id FROM athlete_follows`, []),

  // ── Follow team ────────────────────────────────────────────────────────────
  getTeamFollows:         (user_id)              => all(`SELECT team_id FROM team_follows WHERE user_id=$1`, [user_id]),
  followTeam:             (user_id, team_id)     => one(`INSERT INTO team_follows (user_id, team_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [user_id, team_id]),
  unfollowTeam:           (user_id, team_id)     => run(`DELETE FROM team_follows WHERE user_id=$1 AND team_id=$2`, [user_id, team_id]),
  getFollowersByTeam:     (team_id)              => all(`SELECT user_id FROM team_follows WHERE team_id=$1`, [team_id]),

  // ── Commenti gare ──────────────────────────────────────────────────────────
  getGaraComments:   (gara_id)                          => all(`SELECT id, gara_id, user_id, display_name, body, created_at FROM race_comments WHERE gara_id=$1 AND deleted=false ORDER BY created_at ASC`, [gara_id]),
  addGaraComment:    (gara_id, user_id, display_name, body) => one(`INSERT INTO race_comments (gara_id, user_id, display_name, body) VALUES ($1,$2,$3,$4) RETURNING *`, [gara_id, user_id, display_name, body]),
  deleteGaraComment: (id, user_id, is_admin)            => is_admin
    ? run(`UPDATE race_comments SET deleted=true WHERE id=$1`, [id])
    : run(`UPDATE race_comments SET deleted=true WHERE id=$1 AND user_id=$2`, [id, user_id]),
};

module.exports = { queries, init, tx, rawQuery: (sql, params) => pool.query(sql, params) };

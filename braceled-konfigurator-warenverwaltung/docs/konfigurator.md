# WIRKUNG Wristlink Konfigurator – Technische Dokumentation

Diese Datei beschreibt Logik, Berechnungen und interne Regeln des B2B-Konfigurators (`/konfigurator`). Kunden sehen technische Details wie Kanalanzahl (40/80 CH) **nicht** – sie werden serverseitig ermittelt und in Anfragen gespeichert.

> **Mitarbeiter-Anleitung:** Bei Änderungen an Ablauf, Status, Freigabe, Lager/Fulfillment oder Support-Gotchas auch `docs/mitarbeiter-anleitung.html` (+ PDF) aktualisieren – siehe Hinweis in `docs/TODO.md`.

---

## Ablauf (6 Schritte)

| Schritt | Label | Inhalt |
|--------|--------|--------|
| 0 | Event | Kontakt inkl. **Firmenadresse** (Straße, PLZ, Ort), Szenario, Eventadresse, Zeitraum (`von` / `bis`) |
| 1 | Umfang | Produkt (nur LED Armband wählbar; LED Ball, LED Platine, LED Lanyard, LED-Licht ausgegraut mit Strichzeichnungen), Miete/Kauf, Menge, Bedruckung + Probedruck-Optionen (nur Kauf) |
| 2 | Steuerung | Basis-Station, Gruppenprogrammierung (nur PRO), Techniker/Vorprogrammiert/Repeater (nur PRO) |
| 3 | Zeitraum | Verfügbarkeitsprüfung Bänder (+ Controller), Lieferhinweis bei kurzem Vorlauf |
| 4 | Extras | Lieferland (nur DE), Lieferpakete (Regulär / Express / Eilauftrag), Flex-Rückgabe |
| 5 | Angebot | Zusammenfassung, Preis, Absenden |

Vor dem Konfigurator: **E-Mail-Gate** mit:

- Pflichtfelder: Name, Firma, Telefon, geschäftliche E-Mail
- **B2B-Pflicht-Checkbox** (`B2B_CONFIRMATION_TEXT` in `lib/konfigurator/consent.ts`)
- CRM-Hinweis + Link zur Datenschutzerklärung
- Optionale Marketing-Einwilligung (wirksam **erst nach** Double-Opt-In)
- Double-Opt-In per E-Mail (`/konfigurator/verify?token=…`)

Consent-Versionierung: `CONSENT_TEXT_VERSION` (aktuell 1.4), Speicherung von `consent_ip` und `consent_text_version` auf `leads`. Marketing-Intent bis DOI in `email_verification_tokens.marketing_consent_pending` (Migration 11).

**E-Mail-Domains:** Allgemein `@wirkung-digital.de` · Absender/Team `@braceled-led-armband.com` → `lib/contact-emails.ts`

**Globale CC-Kopie:** Unter `/admin/einstellungen/e-mails` → Versandeinstellungen kann eine CC-Adresse hinterlegt werden (`system_settings.global_cc_email`, Migration 22). Sie erhält bei **allen** ausgehenden Transaktions-Mails eine Kopie (Kunden, Team, DOI, Fulfillment). Leer lassen = deaktiviert. Kein doppeltes CC, wenn Empfänger und CC identisch sind.

**Testmode:** DOI-Bypass nur in Development oder mit `KONFIGURATOR_TESTMODE_ENABLED` + Secret in Production; UI-Button nur außerhalb Production.

### Kontaktdaten & Firmenadresse (Schritt 0)

Pflichtfelder neben Ansprechpartner und Telefon:

| Feld | `QuoteConfig` | Hinweis |
|------|---------------|---------|
| Firma | `kontaktFirma` | |
| Straße und Hausnummer | `kontaktStrasse` | |
| Postleitzahl | `kontaktPlz` | **5-stellig – wird Zugangscode für die Kunden-Statusseite** |
| Ort | `kontaktOrt` | |

Im Wizard erscheint ein kurzer Hinweis: Die PLZ dient als Zugangscode für die Statusseite (Link in den E-Mails).

Hilfsfunktionen: `lib/konfigurator/kontakt-adresse.ts` (`formatKontaktAdresse`, `getQuoteAccessPlz`, `isKontaktAdresseComplete`).

### Kunden-Statusseite (`/angebot/[token]`)

Öffentliche Seite pro Anfrage (`public_token`):

- **PLZ-Gate:** Eingabe der Firmen-PLZ (`POST /api/angebot/[token]/unlock`), danach HttpOnly-Cookie (30 Tage, Pfad `/angebot`)
- **Inhalt:** Angebotsstatus, Stripe-Zahlungslink, Fulfillment-Timeline, Konfiguration, Preisübersicht (B2B)
- **Rate-Limit:** 10 Versuche / 15 Min. pro IP und Token

Implementierung:

| Modul | Zweck |
|-------|--------|
| `lib/konfigurator/plz.ts` | PLZ normalisieren, vergleichen, aus Adresse extrahieren (client-sicher) |
| `lib/konfigurator/angebot-access.ts` | Server: Cookie setzen/prüfen nach erfolgreicher PLZ |
| `components/angebot/plz-gate.tsx` | PLZ-Eingabe |
| `components/angebot/angebot-status-view.tsx` | Status-UI inkl. Fulfillment-Timeline |

### Kundenänderung per Angebots-Link (`?edit=[token]`)

Bis zur Zahlung (`submitted`, `approved`, `payment_pending`) kann der Kunde auf `/angebot/[token]` über den Button **„Anfrage ändern“** seine Anfrage direkt im Konfigurator anpassen — ohne neuen Link oder Support-Kontakt.

**Ablauf:**

1. `/angebot/[token]` → Button „Anfrage ändern“ (nur in editierbaren Status; sonst kein Button)
2. Öffnet `/konfigurator?edit=[token]` — Wizard vorbefüllt aus dem aktuellen Stand der Anfrage
3. `POST /api/konfigurator/update/[token]` speichert die Änderung

**Editierbar:** Menge, Logo/Branding, Druck, Techniker, Flex-Rückgabe, Lieferoptionen.
**Gesperrt:** Eventdatum/Zeitraum — server- und clientseitig erzwungen (Server verwirft abweichende Werte).

**Bei jeder Änderung:**

- Neue Zeile in `quote_request_versions` (append-only Snapshot aus `config_json` + `price_snapshot_json` + Ampel-Stand)
- Status der Anfrage zurück auf `submitted` (erneute Prüfung nötig)
- Alter Stripe-Zahlungslink wird ungültig (`NULL`)
- Hold-Reservierung wird erneuert (alte ANFRAGE-Buchung lösen, neue für aktuelle Menge/Datum)
- Admin/Telegram-Hinweis auf die Kundenänderung

**Ampel im Edit-Modus:** Dieselbe `AvailabilityIndicator`-Komponente wie im normalen Konfigurator, aber **ohne** Stückzahlen und **ohne** zusätzliche Untertitel-Zeilen (z. B. „entspannt · Absenden ok“). Absenden ist auch bei roter Ampel möglich — die Anfrage geht dann in die erneute Prüfung.

**Implementierung:**

| Modul | Zweck |
|-------|--------|
| `scripts/migration/24-quote-request-versions.sql` | Tabelle `quote_request_versions` |
| `lib/konfigurator/quote-versions.ts` | Version schreiben/lesen, `ensureInitialQuoteVersion` für Altbestand |
| `app/api/konfigurator/edit-session/[token]/route.ts` | Lädt Config + Edit-Flags für `?edit=[token]` |
| `app/api/konfigurator/update/[token]/route.ts` | Update-Pfad (Auth: Token + PLZ-Cookie, Eventdatum-Lock, Preis neu, Version schreiben, Hold erneuern, Stripe-Link nullen) |
| `components/konfigurator/configurator-wizard.tsx` | Edit-Modus: Vorbefüllung, Banner, Datum read-only |
| `components/angebot/angebot-status-view.tsx` | „Anfrage ändern“-Button + Versions-Chronologie |

Design-Spec (Entscheidungen, Datenmodell, Fehlerfälle): **`docs/superpowers/specs/2026-07-16-customer-quote-edit-design.md`**

---

## Standard vs. Premium (Armband)

| Aspekt | Standard | Premium |
|--------|----------|---------|
| Physisches Produkt | **Identisch** – gleicher Lagerbestand | **Identisch** |
| Verfügbarkeitsprüfung | Nur `produkt: "armband"` + passende Leuchtgruppen | Gleich – `variante` fließt **nicht** in die Bestandslogik |
| Preis | Basis-Stückpreis | +10 % auf Produkt-Stückpreis |
| Steuerung (UX) | Fernsteuerung per Handcontroller (ECO) | Handcontroller oder PRO Basis-Station |

Die Variante wird in Schritt 3 gewählt, **nach** der ersten Verfügbarkeitsprüfung in Schritt 2. Das ist beabsichtigt: Engpass ist Menge/Zeit, nicht die Variante.

---

## Preisberechnung (`lib/pricing/preis-engine.ts`)

Alle Preise **netto (B2B)**. Zahlung in Deutschland: zzgl. 19 % MwSt.

### Produkte im Konfigurator (Schritt Umfang)

| Produkt | `value` | UI | Hinweis |
|---------|---------|-----|---------|
| LED Armband | `armband` | ✓ wählbar | Strichzeichnung; Lagerpool `G*_40/80ch` |
| LED Textilarmband | `textilband` | ✓ wählbar | LED-Armband mit Textilband und Einmalverschluss; eigene SKUs `T1_40ch`–`T10_40ch`; Controller 40 CH; max. 10 Gruppen |
| LED Ball | `ball` | ausgegraut | „Aktuell hier nicht konfigurierbar“ |
| LED Platine | `platine` | ausgegraut | LED Platine zum Einbau in eigene Event-Elemente (nicht Untersetzer) |
| LED Lanyard | `lanyard` | ausgegraut | „Aktuell hier nicht konfigurierbar“ |
| LED-Licht | `licht` | ausgegraut | IP68-EventLights (Pool/See/Eiskühler) – nur Vorschau |
| LED Zauberstab | `zauberstab` | – | Nicht in der Produktauswahl (nur API/Legacy) |

- Produktkarten mit Strichzeichnungen: `public/images/konfigurator/products/`
- Konfiguration: `PRODUCT_OPTIONS` + `PRODUCT_UNAVAILABLE_HINT` in `lib/konfigurator/product-info.ts`
- Preis-Engine blockiert alle Produkte mit `available: false` über `isProductKonfiguratorAvailable()`
- **Warenverwaltung:** Soft-Hold/Controller wie Armband (`usesArmbandLager`), aber **eigene** Gruppen/SKUs `T*_40ch` (Seed: `scripts/seed-textilband-groups.sql` oder Admin → Neue Leuchtgruppe → Textilband). Bases bleiben die 40-CH-Controller.

Staffelpreise **100–4.000** (Schritt 50). Tabellen in `lib/pricing/preis-engine.ts` (`armband`/`textilband` bis 4.000; `zauberstab`/`licht` bis 2.500 für API/Legacy).

**Textilband:** Kauf 100–500 → 4,30 · 501–1000 → 4,10 · ab 1001 → 3,90; Miete flat 3,90. Nur 40 CH, max. 10 Gruppen.

### Zuschläge & Positionen

| Position | Regel |
|----------|--------|
| Premium-Variante | +10 % auf Produkt-Stückpreis (nur Armband) |
| Bedruckung LED-Element (Kauf) | Setup 120 EUR + Stückpreis nach Staffel (Armband & Textilband) |
| Textilband-Bedruckung | 0,70 €/Stk. bis 250, darüber 0,66 €/Stk.; **Kauf und Miete** (`druckTextilband`) |
| Probedruck + Fotos | 99 EUR netto (optional, nur Kauf + Bedruckung, Schritt Umfang; `probedruckOption: "fotos"`) |
| Probedruck + Versand | 189 EUR netto (optional, nur Kauf + Bedruckung; `probedruckOption: "versand"`) |
| Gruppenprogrammierung | 65 EUR netto **pro programmierter Gruppe** (nur PRO-Station) |
| Basis-Station ECO | Kauf 399 / Miete 250 EUR netto |
| Basis-Station PRO | Nur Miete 649 EUR netto |
| **Lieferpaket Regulär** | 100 EUR netto (20 WT Produktion, Anlieferung bis 2 Werktage vor Event, Rückversand 3 WT) |
| **Lieferpaket Express** | 349 EUR netto (10 WT Produktion, gleiche Anlieferung) |
| **Lieferpaket Eilauftrag** | 919 EUR netto (48 h Produktion + Overnight UPS/TNT, Bedruckung möglich) |
| Flex-Rückgabe | +199 EUR netto (optional bei Regulär/Express: frühere Anlieferung ≥5 WT, Rückversand 8 WT) |
| Versand DE | 90 EUR netto (nur Deutschland im Online-Konfigurator) |
| Techniker | Reisepauschale 400 EUR, 1.200 EUR/Tag, 0,50 EUR/km ab Wehrheim; **min. 7 Tage Vorlauf** |

### Lieferpakete (`lib/konfigurator/lieferpaket.ts`)

Kunde wählt **ein Paket** statt getrennt Lieferzeit + Lieferart. Intern werden `lieferzeit`, `lieferart` und `flex` weiter abgeleitet.

| Paket | `lieferpaket` | Min. Werktage bis Event | Bedruckung |
|-------|---------------|-------------------------|------------|
| Regulär | `regulaer` | 24 | erlaubt |
| Express | `express` | 14 | erlaubt |
| Eilauftrag | `eil` | 5 | möglich |

Formel: **Produktion + Versand + Anlieferungspuffer**. Die Versandlaufzeit beträgt 2 Werktage, bei Eilaufträgen 1 Werktag. Der Anlieferungspuffer beträgt 2 Werktage ohne Flex und 5 Werktage mit Flex.

Bei zu kurzem Vorlauf werden nicht verfügbare Pakete ausgegraut; das schnellste noch mögliche Paket wird vorausgewählt.

`lib/konfigurator/lieferzeit.ts` ist **deprecated** – enthält nur Legacy-Kompatibilitäts-Shims für Tests (`scripts/test-lieferzeit.ts`). Neue Logik ausschließlich in `lieferpaket.ts`.

### Validierung (Auszug)

- Menge **100–4.000**, Schritt 50 (`MIN_MENGE`, `MAX_MENGE`, `MENGE_STEP` in `product-info.ts`)
- Gruppen 0–20; mit PRO-Station mindestens **1 Gruppe**
- Gruppenprogrammierung nur mit `station === "pro"`
- Bedruckung nur bei Kauf (auch mit Eilauftrag möglich)
- PRO-Station nur Miete
- LED Ball, LED Platine, LED Lanyard und LED-Licht im Konfigurator nur Vorschau („Aktuell hier nicht konfigurierbar“)
- Techniker nur ab 7 Tagen Vorlauf bis Event
- Lieferland Online-Konfigurator: nur Deutschland

---

## Verfügbarkeit – Übersicht

```mermaid
flowchart TD
  subgraph bands [LED-Bänder]
    A[resolveKanalanzahl] --> B[Leuchtgruppen mit passender CH]
    B --> C[Aggregate Bestand / Belegung]
    C --> D[Stress-Ampel + Kurzvorlauf-Floor]
  end
  subgraph ctrl [Controller]
    E[station_typ + kanalanzahl] --> F[bases-Tabelle]
    F --> G[1 Gerät pro Basis-Datensatz]
    G --> H[Stress-Balken ohne Zahlen]
  end
  subgraph grp [Gruppenprogrammierung PRO]
    I[gruppenGroessen pro Slot] --> J[AG↔PG Zuordnung G-Pools]
    J --> K[Max 3 PG pro AG]
  end
```

### Kunden-UI: keine absoluten Stückzahlen

Bei Bändern und Controllern werden **keine** freien/belegten Stückzahlen angezeigt – nur:

- Farbverlauf-Balken (Stress-Score 0–100 %)
- Textlabel (z. B. „Entspannt“, „Kurzer Vorlauf – nur Lagerbestand“)
- Qualitative Aussage: „voraussichtlich verfügbar“ / „nicht verfügbar“

Intern bleiben `frei`, `bestand`, `belegt` in der API für Berechnungen erhalten.

**Dateien:** `availability-indicator.tsx`, `station-availability-indicator.tsx`, `configurator-wizard.tsx` (Fehlermeldungen ohne „X Stück fehlen“).

---

### Produkt-Verfügbarkeit (Schritt 2)

**Logik:** `lib/actions/n8n-api.ts` → `checkProductAvailability()`

1. Leuchtgruppen über `resolveGroupsForProduct("armband", kanalanzahl)` (nur passende `groups.kanalanzahl`)
2. Freie Bänder über alle Batches je Gruppe aggregieren
3. Buchungen, Vorlauf (`departure_buffer_days`, Default 6 Werktage) und Nachlauf (`return_buffer_days`, Default 5 Tage) berücksichtigen
4. Stress-Ampel: `computeAvailabilityStress()` in `availability-stress.ts`

| Konstante | Wert | Bedeutung |
|-----------|------|-----------|
| `LONG_LEAD_MONTHS` | 4 | Ab 4 Monaten Vorlauf: entspannt grün, auch bei knappem Lager mit Hinweis |
| `SHORT_LEAD_WEEKS` | 3 | Unter 3 Wochen (21 Tage): Ampel **mindestens gelb** |
| `SHORT_LEAD_DAYS` | 21 | = 3 × 7 Tage |
| `SHORT_DELIVERY_WARNING_DAYS` | 14 | Separater Lieferhinweis (siehe unten) |

**Kurzer Vorlauf (< 3 Wochen):** Grün wird per `applyShortLeadFloor()` auf Gelb gecappt mit Label *„Kurzer Vorlauf – nur Lagerbestand“* – weil keine Nachbestellung mehr möglich ist, nur Lagerzugriff.

**Langfristig (≥ 4 Monate):** `verfuegbar = true` auch bei knappem Pool; Hinweis: *„Aktuell knapp auf Lager – mit über 4 Monaten Vorlauf voraussichtlich realisierbar.“*

### Inventory-Hardening (2026-10-24)

| Thema | Regel |
|-------|--------|
| **Kanalanzahl** | Dieselbe `kanalanzahl` fließt durch Ampel (`checkProductAvailability`), Hold (`createQuoteHoldBooking` → `findBestAllocation`) und Freigabe (`revalidateAvailability`). |
| **Submit** | `kanalanzahl` wird beim Absenden **immer serverseitig** neu aufgelöst (`resolveKanalanzahlForConfig`); Client-Wert wird nicht vertraut. |
| **Soft-Cancel** | Hold-Freigabe setzt Status `STORNIERT` (kein DELETE). Verfügbarkeits-/Belegungsqueries ignorieren stornierte Buchungen. |
| **Ledger = SoT** | `bookings` / `booking_items` sind Wahrheitsquelle für Verfügbarkeit; `inventory_lots.menge` ist abgeleiteter Cache (nicht Check-Quelle). |
| **Miet-Schreibpfad** | Unter Advisory-Lock: Kalender + Puffer wie die Ampel (`getAvailabilityForGroupBatchesByDateRange`). |
| **Verkauf-Schreibpfad** | Unter Lock: Punkt-Bestand (`getAvailabilityForGroupInternal`) – physischer Abgang. |

### Zwei getrennte Vorlauf-Hinweise

| Schwelle | Ebene | Kunden-Hinweis |
|----------|-------|----------------|
| **< 21 Tage** | Verfügbarkeits-Stress (Ampel) | Mindestens Gelb, Label „Kurzer Vorlauf – nur Lagerbestand“ |
| **< 14 Tage** | Lieferumsetzung (Alert) | „Wir müssen prüfen, ob eine Lieferung in der kurzen Zeit möglich ist.“ |

Die 14-Tage-Warnung ist **unabhängig** von der Ampel-Farbe und erscheint als separater Amber-Alert in Schritt 2.

---

### Controller-Verfügbarkeit

**Logik:** `lib/konfigurator/station-availability.ts` → `checkStationAvailability()`

#### Verknüpfung Admin ↔ Konfigurator

Controller werden **nicht** mehr per Namensraten (`eco`/`pro` im Bezeichnungsfeld) gefunden, sondern über:

| Feld in `bases` | Werte | Pflicht bei Neuanlage |
|-----------------|-------|----------------------|
| `station_typ` | `eco` \| `pro` \| `keine` | Ja (Admin „Neue Basis“) |
| `kanalanzahl` | `40` \| `80` | Ja |
| `seriennummer` | z. B. `WL-PRO-00001` | Ja (physisch aufgedruckt; Migration 20); Pflicht bei Lager-Zuweisung |

Neue Basen erhalten automatisch die nächste freie Nummer (`WL-ECO-…` / `WL-PRO-…`). Admin bearbeitbar in `editable-base-row.tsx`.

Der Konfigurator filtert: `WHERE station_typ = {eco|pro} AND kanalanzahl = {aufgelöste CH}`.

Wenn keine passende Basis hinterlegt ist: `verfuegbar: true` mit Hinweis *„Kein ECO/PRO-Controller hinterlegt – Verfügbarkeit wird manuell geprüft“* (kein Blocker).

#### Bestandszählung pro Basis-Datensatz

Jeder Eintrag in `bases` = **1 physisches Gerät**. Ohne ZUGANG-Buchung gilt `gesamtsumme = 1` (Fix in `getBaseAvailability`, `getBaseAvailabilityByDateRange`, `getBaseStats`).

**Früherer Bug:** Basis ohne ZUGANG-Buchung → Bestand 0 → fälschlich „nicht verfügbar“.

#### UI

- Nur Farbbalken + qualitative Aussage (wie bei Bändern)
- Keine Anzeige „X Controller frei“
- Stress-Labels: „Controller verfügbar“ / „Controller knapp“ / „Controller nicht verfügbar“

Controller-Verfügbarkeit erscheint in Schritt 2 (wenn Station schon gewählt) und Schritt 3 (nach Stationswahl).

---

### Gruppenprogrammierung (nur PRO)

**UI (Schritt 3):**

- Schieberegler **Anzahl Gruppen** (1–20, begrenzt durch `floor(menge / 50)`)
- Pro Gruppe eigener Schieberegler **„Bänder in Gruppe N“** (50er-Schritte)
- Summe aller Gruppen-Bänder ≤ Gesamtmenge (Schritt 1)
- Verfügbarkeitshinweis pro Slot ohne Lager-Stückzahlen

**Preis:** 65 EUR netto × **Anzahl Gruppen** (nicht × Bänder pro Gruppe).

#### Lager-Zuordnung (AG ↔ PG)

**AG** = Anfragegruppe (Kunden-Slot). **PG** = physikalische Lagergruppe (`group_id` / z. B. `G1_40ch`).

- Eine PG gehört höchstens **einer** AG (exclusive) — eine PG ist nur einmal ansteuerbar.
- Pro AG höchstens **3 PGs** (`MAX_PHYSICAL_GROUPS`) für den Mengensplit.
- Slot-Nummer muss nicht der G-Nummer entsprechen (AG1 darf z. B. aus G7+G12 kommen).
- `physischeGruppen` (Kunden-Hinweis „über X …“) = Anzahl **aller** genutzten PGs über alle AGs.

**Logik:** `lib/konfigurator/group-allocation.ts` → `allocateGroupProgramming()` (Greedy: AGs nach Größe absteigend, größte freie PGs zuerst).

**API:** `POST /api/konfigurator/session` mit `action: "group-availability"`.

---

## Kanalanzahl 40 / 80 CH (nur intern)

**Nicht im Kunden-UI.** Auflösung: `lib/konfigurator/resolve-kanalanzahl.ts`

| Situation | Regel |
|-----------|--------|
| Produkt ≠ Armband | Immer 40 CH (Default) |
| **≥ 11 programmierte Gruppen** | **Pflicht 80 CH** (`GRUPPEN_80CH_MIN = 11`, d. h. `gruppen > 10`) |
| Bis 10 Gruppen | 40 oder 80 CH – automatisch nach Verfügbarkeit |
| Bevorzugung | Zuerst 40 CH prüfen, dann 80 CH |
| Prüfung je CH | Produkt-Verfügbarkeit, Controller (falls gewählt), Gruppenprogrammierung (falls PRO) |

Die aufgelöste Kanalanzahl wird in `config.kanalanzahl` gespeichert (Submit, Admin-Anfragen).

**40 CH und 80 CH** betreffen sowohl **Bändchen** (Leuchtgruppen) als auch **Controller** (Basen) – beide müssen zur gleichen Kanalanzahl passen.

### Leuchtgruppen im Admin

**Empfohlenes Namensschema:** `G{Slot}_{40|80}ch` (z. B. `G1_40ch`, `G12_80ch`)

- Slots G1–G20 (`LEUCHTGRUPPE_MAX_SLOT`)
- `createGroup({ slot, kanalanzahl })` erzeugt den Namen automatisch
- `product-mapping.ts`: `isArmbandLeuchtgruppe()` erkennt `G{n}_{40|80}ch` als Armband-Lagergruppe
- Spalte `groups.kanalanzahl` (Migration `08-groups-kanalanzahl.sql`, Default 40)

**Legacy-Namen** (z. B. `G1`, `G2`) funktionieren nur, wenn sie über Produkt-Mapping (`WRISTLINK_PRODUCT_MAPPING` / `system_settings.product_mapping`) erfasst sind. Für neue Gruppen immer das Schema `G{n}_{40|80}ch` verwenden.

---

## Gruppenprogrammierung – Kundenregeln

1. Nur bei Auswahl **PRO Basis-Station**
2. Mindestens **1 Gruppe**, maximal 20 (bzw. `floor(menge/50)`)
3. Schieberegler Anzahl Gruppen: 1–max
4. Schieberegler Bänder pro Gruppe: 50er-Schritte, Summe ≤ `menge`, je Gruppe min. 50
5. Preis: 65 EUR netto × Anzahl Gruppen
6. Intern: max. 3 PGs **pro AG**, PG↔AG exclusive

**Config-Felder:** `gruppen` (Anzahl), `gruppenGroessen[]` (Bänder pro Slot). Hilfslogik: `lib/konfigurator/gruppen-config.ts`.

---

## Admin-Workflows

### Neue Leuchtgruppe

Pflichtfelder in Admin → „Neue Gruppe“:

- **Slot** G1–G20 (bereits belegte Slot/CH-Kombinationen sind gesperrt)
- **Kanalanzahl** 40 CH oder 80 CH

Erzeugt automatisch `G{n}_{40|80}ch` + zugehörige SKU (`LED_BAND`).

### Neue Basis (Controller)

Pflichtfelder:

- Bezeichnung, Hersteller
- **Stationstyp:** ECO Handcontroller \| PRO Basis-Station \| Keine Zuordnung
- **Kanalanzahl:** 40 CH \| 80 CH
- Optional: Charge, Firmware, Anzahl (ZUGANG-Buchungen)

Bearbeiten: `EditableBaseRow` – Bezeichnung und `station_typ` änderbar.

### Admin-Tabellen

| Tabelle | Relevante Spalten |
|---------|-------------------|
| Leuchtgruppen | Name, Kanalanzahl |
| Basen | Bezeichnung, Stationstyp, Kanalanzahl, Charge |

### Datenbank-Migrationen

| Migration | Inhalt |
|-----------|--------|
| `07-base-station-typ.sql` | `bases.station_typ` (eco/pro/keine), Backfill aus Bezeichnung |
| `08-groups-kanalanzahl.sql` | `groups.kanalanzahl` (Default 40) |
| `09-fulfillment-email-templates.sql` | Fulfillment, E-Mail-Templates, Zahlungsfelder |
| `13-email-templates-v2.sql` | Überarbeitete Kunden-Mail-Texte + `{{status_url}}`-Hinweise |
| `14-versand-dienstleister.sql` | `versand_dienstleister` auf `quote_requests` und `quote_fulfillment_events` |
| `17-email-templates-angebot.sql` | Freigabe-Mails: Menge, Eventdatum, Lieferort |
| `18-fulfillment-comments.sql` | `internal_note` auf Events; `{{kommentar}}` aus Fulfillment-Templates entfernt |
| `19-booking-items-nullable-group.sql` | `booking_items.group_id` optional (Basis-Zuweisung) |
| `20-bases-seriennummer.sql` | `bases.seriennummer` (UNIQUE, physisch aufgedruckt) |
| `21-packing-docs-printed.sql` | Packlisten-Druckstatus |
| `22-global-cc-email.sql` | `global_cc_email` in `system_settings` (CC für alle Mails) |
| `11-lead-consent-doi.sql` | B2B-Bestätigung, Marketing nach DOI |

---

## Admin: Anfragen & Fulfillment

Übersicht der Admin-Oberfläche für Konfigurator-Anfragen (`/admin/anfragen`).

### Lebenszyklus

```
submitted → approved (ohne Stripe) / payment_pending (mit Stripe)
         → paid → Fulfillment-Schritte → zurueckgepackt
         → rejected / expired / cancelled
```

- **Freigabe ohne Stripe:** für Überweisungen / Rechnung vorab – Kunde erhält Angebotslink, Admin markiert Zahlung manuell.
- **Freigabe mit Stripe:** Checkout-Link per E-Mail; Webhook setzt `paid`. `NEXT_PUBLIC_APP_URL` muss gültige HTTPS-URL sein (ohne Zeilenumbruch).
- **Freigabe-Performance:** Kunden-Mail wird asynchron versendet (`after()`), UI antwortet sofort nach DB-Update.
- **Angebots-PDF:** vor Freigabe manuell anlegen (sevDesk-Button oder Upload); Anhang bei Freigabe- und Zahlungs-Mail – siehe **`docs/sevdesk-angebote.md`**.
- **Fulfillment** startet erst nach `paid` (nicht bei Freigabe).
- **Bestandsbuchung (Miete):** Hold (`ANFRAGE`) bei Submit; `BESTAETIGT` erst bei Zahlung. Hold-Freigabe / Edit-Renewal: alte Buchung → `STORNIERT` (Soft-Cancel), nicht DELETE.
- **Bestandsbuchung (Kauf):** keine Reservierung beim Submit; Verkaufsbuchung (`VERKAUF`) erst bei Zahlung (`finalizeQuoteBookingOnPayment`). Fehlende Buchung: Retry über Lager-Panel oder `scripts/repair-quote-bookings.mjs`.
- **Verfügbarkeit SoT:** Ledger (`booking_items`); `inventory_lots.menge` nur Cache. Miet-Check unter Lock = Kalender+Puffer; Verkauf = Punkt-Bestand.
- **Aufträge vs. Buchungen:** Konfigurator-Anfragen unter `/warenverwaltung/auftraege`; Tab „Buchungen“ = manuelle Lagerbuchungen.

### Fulfillment-Schritte

| Schritt | Mail-Template | Besonderes |
|---------|---------------|------------|
| `angenommen` | – | automatisch bei Zahlung |
| `vorbereitet` | `fulfillment_vorbereitet` | |
| `verpackt` | `fulfillment_verpackt` | Label „Zusammengepackt“; vollständige Lager-Zuweisung Pflicht vor `bedruckt` und Lagerlabels |
| `bedruckt` | `fulfillment_bedruckt` | nur bei Bedruckung; physisch **nach** Zusammenpacken |
| `versand_beauftragt` | `fulfillment_versand_beauftragt` | Tracking + Versand-Dienstleister (UPS/DHL/TNT) Pflicht |
| `versandt` | `fulfillment_versandt` | |
| `ruecksendung_angekommen` | `fulfillment_ruecksendung_angekommen` | |
| `zurueckgepackt` | `fulfillment_zurueckgepackt` | Rückgabe-Buchung möglich |

Pro Fulfillment-Schritt im Admin:
- **Kundenkommentar** (optional) – wird automatisch vor der Signatur in die Mail eingefügt, wenn ausgefüllt
- **Interne Notiz** (optional) – nur in der Backend-Historie, nicht in der Kunden-Mail

Vorlagen und Versandeinstellungen unter `/admin/einstellungen/e-mails`:
- **Versandeinstellungen:** globale CC-Adresse für alle ausgehenden Mails (`global_cc_email`)
- **Templates:** Freigabe, Zahlung, Fulfillment – Kundenfreundliche Standardtexte ab Migration `13-email-templates-v2.sql`

**Platzhalter:** `{{kunde_anrede}}`, `{{anfrage_id}}`, `{{kunde_name}}`, `{{kunde_firma}}`, `{{menge}}`, `{{event_datum}}`, `{{lieferort}}`, `{{angebot_netto}}`, `{{angebot_brutto}}`, `{{zahlungslink}}`, `{{zahlungslink_block}}`, `{{status_url}}`, `{{angebot_url}}`, `{{tracking_nr}}`, `{{versand_dienstleister}}`, `{{tracking_info}}`, `{{ablehnungsgrund}}`, `{{zahlungsnotiz}}`

Kundenkommentare bei Fulfillment-Schritten brauchen **keinen** Platzhalter mehr – sie werden beim Versand automatisch eingefügt (`appendCustomerCommentToEmail` in `lib/konfigurator/email-template-render.ts`).

### Fulfillment-Fälligkeit (`lib/konfigurator/fulfillment-timing.ts`)

Berechnet Zieltermine und Dringlichkeit für offene Aufträge (`paid`, Fulfillment nicht abgeschlossen):

| Paket / Phase | Fälligkeit (Admin-Priorität) |
|---------------|----------------------------|
| Ohne Flex (Regulär, Express, Eilauftrag) | Anlieferung bis **2 Werktage vor Event** (`config_json.von`) |
| Mit Flex | Anlieferung bis **5 Werktage vor Event** |
| Eilauftrag ohne Eventdatum | **2 Kalendertage nach Zahlung** (`paid_at`) |
| Nach Versand (`versandt` / `ruecksendung_angekommen`) | Rücksendung **3 Werktage nach Eventende** |

Die Lager-Packlisten verwenden dieselbe Anlieferungsfrist und berücksichtigen die Versandlaufzeit:

| Modus | Anlieferung beim Kunden | Versand aus Lager |
|-------|-------------------------|-------------------|
| Standard | **2 Werktage** vor Event | **2 Werktage** vor Anlieferung |
| Flex (`flexRueckgabe` / `lieferart: flex`) | **5 Werktage** vor Event | **2 Werktage** vor Anlieferung |
| Kurierfahrt (`eil` / `overnight`) | **2 Werktage** vor Event | **1 Werktag** vor Anlieferung |

Bereits versendet: tatsächliches Versanddatum aus Fulfillment-Event (`versand_beauftragt` / `versandt`), Anlieferung weiterhin Plantermin.

Dringlichkeit: `overdue` · `due_today` · `due_soon` (≤3 Tage) · `ok` · `unknown`

Admin-Übersicht `/warenverwaltung/auftraege`: Karte **„Nächste Aufträge in Bearbeitung“** – die drei dringendsten offenen Aufträge mit Fälligkeitslabel und nächstem Schritt (`components/admin/upcoming-fulfillment-orders.tsx`).

Test: `npx tsx scripts/test-fulfillment-timing.ts`

### Auftragsdetail: Abwicklung, Lager, Info

Route `/warenverwaltung/auftraege/[id]` – drei Tabs (`components/admin/auftrag-detail-view.tsx`):

| Tab | Inhalt |
|-----|--------|
| **Abwicklung** | Stepper + aktueller Schritt + Footer (← letzter Schritt / Schritt abschließen) |
| **Lager** | Nachschlagewerk: Buchung, Chargen, Basis, Rückgabe |
| **Info** | Status, Konfiguration, Preis, Stripe, Kunden-Link, Notizen |

Spec: **`docs/auftrag-detail-ux-redesign.md`**

### Lager & Bestand

**Im Tab Abwicklung** (Schritt „Material zuweisen“): eingebettetes Lager-Panel (`QuoteWarehousePanel` mit `embedded`).  
**Im Tab Lager:** dieselben Daten als Referenz (`variant="reference"`, dezentes „Zuweisung ändern“).

Implementierung: `components/admin/quote-warehouse-panel.tsx`

| Bereich | Verhalten |
|---------|-----------|
| Verfügbarkeit | Tabelle je Leuchtgruppe × Charge (Ledger-basiert, eigene Buchung wird zurückgerechnet) |
| Chargen-Zuweisung | Mehrere Zeilen möglich (z. B. 100× G1 + 200× G2); Summe = Auftragsmenge; Button „Vorschlag übernehmen“ (`suggestBandAllocation`) |
| Basis-Station | Einzelnes Gerät mit **Seriennummer** (`bases.seriennummer`, Migration 20); Pflicht vor Zuweisung |
| Fehlende Buchung | Button „Verkaufsbuchung jetzt anlegen“ / „Reservierung jetzt anlegen“ (`ensureQuoteBooking`) |

**LED-Bänder (gemeinsamer Pool):** Verkauf und Miete ziehen aus demselben Bestand. Ledger: `ZUGANG − VERKAUF − Defekt − In Vermietung` (je Gruppe/Charge). Konfigurator aggregiert über alle Chargen; Lager-Zuweisung arbeitet charge-spezifisch.

### Lagerunterlagen drucken (A6 Thermodruck)

Im Schritt **„Lagerunterlagen drucken“** (Tab Abwicklung): Footer-Button **„Lagerunterlagen öffnen“** → Popup (`QuotePackingPrintModal`). **Gesperrt**, bis Zuweisung vollständig (`isQuoteWarehouseReadyForPrint`).

Schritt abschließen: **„Druck erledigt – Schritt abschließen“** → setzt `packing_docs_printed_at` (Migration 21, `confirmPackingDocsPrinted()`).

| Tab im Popup | Inhalt |
|-----|--------|
| Tüten-Labels | 1 A6-Seite pro programmierter Gruppe (`gruppenGroessen[]`); groß `1/7`; Bandanzahl; physische Gruppe + Charge; Logo bei Bedruckung; Versand-/Anliefertermine |
| Checkliste | Abhak-Liste Gruppen + Zubehör; Bedruckungs-Hinweise; Versand-/Anliefertermine |
| Übersicht | Kompakte Lager-Gesamtübersicht inkl. Buchungszuordnung |

Vorschau und Druck **im Popup** (iframe, `contentWindow.print()`). Druckrouten (auth, ohne App-Chrome):  
`/warenverwaltung/auftraege/[id]/druck/labels` · `…/checkliste` · `…/uebersicht`

Daten: `lib/konfigurator/packing-sheet.ts` (`buildPackingSheetData`); Loader `lib/konfigurator/packing-sheet-loader.ts`.

Format: A6 (105 × 148 mm), s/w, ein Thermodrucker.

### Pipeline Lager-Schritte

Zwischen Fulfillment `vorbereitet` und `verpackt` (UI-only, `lib/konfigurator/order-pipeline.ts`):

1. **Material zuweisen** – abgeleitet aus vollständiger Zuweisung  
2. **Lagerunterlagen drucken** – abgeleitet aus `packing_docs_printed_at`  
3. **Zusammengepackt** – Fulfillment-Schritt `verpackt` inkl. Pack-Checkliste im Schritt-Inhalt

`{{status_url}}` und `{{angebot_url}}` zeigen auf dieselbe Route (`/angebot/[public_token]`). In Mails wird auf den Zugang mit der **Postleitzahl der Firmenadresse** hingewiesen.

**Templates mit Status-Link:**

| Template | Anlass |
|----------|--------|
| `quote_approved_stripe` | Freigabe mit Stripe |
| `quote_approved_manual` | Freigabe ohne Stripe |
| `quote_paid` | Zahlung eingegangen |
| `fulfillment_*` (8 Schritte) | Fulfillment-Updates |
| *(hardcoded)* | Anfrage-Bestätigung nach Konfigurator-Submit |

**Versandformat:** Alle Transaktions-Mails werden als Plain-Text **und** HTML versendet (`lib/konfigurator/email-html.ts` → `lib/konfigurator/email.ts`). Optionale globale CC-Kopie: `lib/konfigurator/email-settings.ts` (`getGlobalCcEmail`, `resolveCcRecipients`).

| Schritt | Verhalten |
|---------|-----------|
| `normalizeBrokenUrls()` | Getrennte URL-Zeilen (`https://domain` + `/angebot/uuid`) zusammenführen |
| Plain-Text | URLs in spitze Klammern: `<https://…>` |
| HTML | `<a href="…">` mit kurzem Linktext (z. B. „Angebot und Status öffnen“) |

**Freigabe-Mail (Migration 17):** neuer Angebotstext mit `{{menge}}`, `{{event_datum}}`, `{{lieferort}}`, nur Netto-Summe, optional `{{zahlungslink_block}}` bei Stripe.

**Tests:** `npx tsx scripts/test-email-links.ts` · `npx tsx scripts/test-fulfillment-timing.ts`

### Admin-UI-Komponenten

| Route / Komponente | Funktion |
|--------------------|----------|
| `/admin/einstellungen/e-mails` | E-Mail-Einstellungen: globale CC-Adresse + Template-Editor |
| `email-delivery-settings` | CC-Adresse speichern (`global_cc_email`) |
| `email-template-editor` | Betreff/Body/`send_by_default` je Template |
| `/admin/anfragen` | Liste inkl. Fulfillment-Spalte + Prioritäts-Karte (3 dringendste Aufträge) |
| `/admin/anfragen/[id]` | Detail: Freigabe, Zahlung, Fulfillment, Rückgabe |
| `upcoming-fulfillment-orders` | Fälligkeits-Karte auf der Anfragen-Übersicht |
| `quote-approval-actions` | Annehmen/Ablehnen, Stripe-Toggle, Mail-Vorschau |
| `quote-payment-actions` | „Zahlung eingegangen“ (Überweisung) |
| `quote-offer-pdf-upload` | sevDesk-Angebot erstellen / PDF hochladen |
| `/warenverwaltung/auftraege/[id]` | Auftragsdetail: Tabs Abwicklung / Lager / Info |
| `auftrag-detail-view` | Tab-Container |
| `quote-order-workflow` | Stepper, Schritt-Inhalt, Footer-Navigation |
| `order-pipeline-stepper` | Kreis-Stepper (Pipeline inkl. Material + Druck) |
| `order-packing-checklist-ui` | Pack-Checkliste im Schritt „Gepackt“ |
| `quote-packing-print-modal` | Lagerunterlagen-Popup (A6) |
| `quote-fulfillment-workflow` | Fulfillment-Formular; Advance-Button für Footer |
| `quote-warehouse-panel` | Lager (Tab + embedded in Schritt Material) |
| `quote-return-section` | Rückgabe bei `zurueckgepackt` |

Details: `MIGRATION.md` Abschnitt 5 · sevDesk-Ablauf: **`docs/sevdesk-angebote.md`**

---

## Szenario Hochzeit

Bei Auswahl „Hochzeit“ erscheint ein Hinweis (erst nach Klick):

> Wir liefern ausschließlich an Gewerbekunden (B2B). Für Privatpersonen gelten die Kosten zzgl. MwSt.

---

## Datenmodell Anfrage (`QuoteConfig`)

Wesentliche Felder in `config_json` der Anfrage:

| Feld | Beschreibung |
|------|--------------|
| `produkt`, `modus`, `menge`, `von`, `bis` | Kernkonfiguration |
| `variante` | `standard` \| `premium` (nur Armband, Preis – nicht Bestand) |
| `station`, `stationModus` | `eco` \| `pro` \| `keine` + `kauf` \| `miete` |
| `gruppen`, `gruppenGroessen[]` | Gruppenprogrammierung PRO |
| `kanalanzahl` | Intern, serverseitig aufgelöst (40 \| 80) |
| `druck`, `probedruckOption`, `probedruck`, `logoId` | Bedruckung + Probedruck (Schritt Umfang bei Kauf) |
| `lieferpaket`, `flexRueckgabe`, `lieferart`, `flex`, `lieferzeit` | Lieferpaket + abgeleitete Legacy-Felder |
| `techniker*` | Techniker-Optionen (Schritt Extras) |
| Kontakt | `kontaktName`, `kontaktFirma`, `kontaktTelefon`, `kontaktStrasse`, `kontaktPlz`, `kontaktOrt` |
| Event | `technikerAdresse` (Veranstaltungsort, getrennt von Firmenadresse) |

Admin-Summary (`lib/actions/quotes.ts`) zeigt Kanalanzahl und Gruppenverteilung (`G1: 500, G2: 500, …`).

---

## API-Endpunkte (Konfigurator)

| Route | Aktion / Zweck |
|-------|----------------|
| `POST /api/konfigurator/session` | `price`, `availability`, `station-availability`, `group-availability` |
| `POST /api/konfigurator/submit` | Anfrage speichern (mit aufgelöster Kanalanzahl) |
| `GET /api/konfigurator/session` | Verifizierte Lead-Session |
| `POST /api/angebot/[token]/unlock` | PLZ-Prüfung für Kunden-Statusseite |

Jede Session-Aktion bei Armband löst zuerst `resolveKanalanzahlForConfig()` auf; die Antwort enthält `kanalanzahl` für das Frontend (nur intern genutzt, nicht angezeigt).

---

## Relevante Dateien

| Datei | Zweck |
|-------|--------|
| `components/konfigurator/email-gate-form.tsx` | E-Mail-Gate, B2B-Checkbox, DOI-Formular |
| `lib/konfigurator/consent.ts` | Consent-Texte, B2B-Hinweise |
| `lib/contact-emails.ts` | E-Mail-Domain-Konstanten |
| `lib/actions/leads.ts` | DOI, Marketing nach Bestätigung, Testmode |
| `components/konfigurator/configurator-wizard.tsx` | UI-Wizard, Gruppen-Schieber, API-Aufrufe |
| `components/konfigurator/availability-indicator.tsx` | Bänder-Stress-Balken (ohne Stk.) |
| `components/konfigurator/station-availability-indicator.tsx` | Controller-Stress-Balken (ohne Stk.) |
| `lib/konfigurator/lieferpaket.ts` | Lieferpakete, Vorlauf-Filter, Flex-Rückgabe, Techniker-Mindestvorlauf |
| `components/konfigurator/option-card.tsx` | Produktkarten inkl. Strichzeichnungen |
| `lib/konfigurator/product-info.ts` | `PRODUCT_OPTIONS`, Mengenlimits, `PRODUCT_UNAVAILABLE_HINT` |
| `lib/pricing/preis-engine.ts` | Preislogik inkl. Premium, Lieferpakete, Probedruck-Varianten |
| `lib/konfigurator/resolve-kanalanzahl.ts` | Kanalanzahl-Auflösung |
| `lib/konfigurator/kanalanzahl.ts` | Konstanten 40/80 CH, `MAX_PHYSICAL_GROUPS` |
| `lib/konfigurator/leuchtgruppen.ts` | G-Slot-Benennung, 80-CH-Pflicht ab 11 Gruppen |
| `lib/konfigurator/group-allocation.ts` | AG↔PG-Zuordnung, max. 3 PGs pro AG |
| `lib/konfigurator/gruppen-config.ts` | `gruppenGroessen[]`, Clamp auf Menge |
| `lib/konfigurator/station-availability.ts` | Controller-Verfügbarkeit per `station_typ` + CH |
| `lib/konfigurator/station-types.ts` | ECO / PRO / keine Labels |
| `lib/konfigurator/availability-stress.ts` | Stress-Scores, Kurzvorlauf-Floor, 14-Tage-Konstante |
| `lib/product-mapping.ts` | Leuchtgruppen-Zuordnung, `resolveGroupsForProduct()` |
| `lib/actions/n8n-api.ts` | Produkt-Verfügbarkeit |
| `lib/actions/bookings.ts` | Basis-Bestand (1 Gerät ohne ZUGANG) |
| `lib/actions/quote-booking.ts` | Verkaufsbuchung / Reservierung, `ensureQuoteBooking` |
| `lib/actions/quote-warehouse.ts` | Lager-Zuweisung, `isQuoteWarehouseReadyForPrint` |
| `lib/konfigurator/band-allocation.ts` | Chargen-Vorschlag (`suggestBandAllocation`) |
| `lib/actions/admin.ts` | `createGroup`, `createBase` mit Pflichtfeldern inkl. Seriennummer |
| `lib/actions/quotes.ts` | Freigabe, Zahlung, Mail-Vorschau |
| `lib/actions/fulfillment.ts` | Fulfillment-Schritte, Tracking, Versand-Dienstleister |
| `lib/konfigurator/fulfillment-status.ts` | Schritt-Labels und Reihenfolge |
| `lib/konfigurator/fulfillment-timing.ts` | Fälligkeitsberechnung, Dringlichkeit, Packlisten-Termine (Versand/Anlieferung) |
| `lib/konfigurator/packing-sheet.ts` | Lager-Packlisten-Daten (`buildPackingSheetData`) |
| `lib/konfigurator/packing-sheet-loader.ts` | Quote + Warehouse + Events für Druckseiten |
| `components/admin/quote-packing-print-modal.tsx` | Modal „Lagerunterlagen“ auf Auftragsdetail |
| `components/print/quote-bag-labels.tsx` | A6 Tüten-Labels |
| `components/print/quote-packing-checklist.tsx` | A6 Pack-Checkliste |
| `components/print/quote-warehouse-overview.tsx` | A6 Lagerübersicht |
| `components/print/packing-shipping-dates.tsx` | Versand-/Anliefertermine auf Drucklayouts |
| `app/warenverwaltung/auftraege/[id]/druck/*/page.tsx` | Druckrouten labels / checkliste / uebersicht |
| `lib/konfigurator/versand-dienstleister.ts` | UPS/DHL/TNT-Optionen und Labels |
| `lib/konfigurator/email-template-render.ts` | E-Mail-Platzhalter |
| `lib/konfigurator/email-html.ts` | URL-Normalisierung, Plain-Text-Klammern, HTML-Linktexte |
| `lib/konfigurator/email.ts` | Resend-Versand (`text` + `html`, zentral, optional CC) |
| `lib/konfigurator/email-settings.ts` | Globale CC-Adresse aus `system_settings` |
| `components/admin/email-delivery-settings.tsx` | Admin-UI: CC-Adresse |
| `components/admin/email-template-editor.tsx` | Admin-UI: E-Mail-Templates |
| `scripts/test-email-links.ts` | Regressionstest Status-/Zahlungs-URLs in Kunden-Mails |
| `lib/konfigurator/kontakt-adresse.ts` | Firmenadresse formatieren, PLZ für Status-Zugang |
| `lib/konfigurator/plz.ts` | PLZ-Hilfsfunktionen (client-sicher) |
| `lib/konfigurator/angebot-access.ts` | Server: Cookie-Zugang für Statusseite |
| `components/angebot/plz-gate.tsx` | PLZ-Eingabe vor Statusansicht |
| `components/angebot/angebot-status-view.tsx` | Kunden-Statusseite (Angebot + Fulfillment) |
| `app/angebot/[token]/page.tsx` | Öffentliche Status-Route |
| `components/admin/admin-actions.tsx` | Admin-Formulare Gruppe/Basis |
| `components/admin/upcoming-fulfillment-orders.tsx` | Prioritäts-Karte „Nächste Aufträge in Bearbeitung“ |
| `components/admin/editable-base-row.tsx` | Stationstyp + Seriennummer bearbeiten |
| `components/admin/quote-warehouse-panel.tsx` | Lager (Tab + Schritt Material) |
| `components/admin/auftrag-detail-view.tsx` | Tabs Abwicklung / Lager / Info |
| `components/admin/quote-order-workflow.tsx` | Auftragsabwicklung: Stepper, Schritt, Footer |
| `components/admin/order-pipeline-stepper.tsx` | Kreis-Stepper inkl. Material + Druck |
| `components/admin/quote-packing-print-modal.tsx` | Lagerunterlagen-Popup |
| `lib/konfigurator/order-pipeline.ts` | Pipeline-Phasen inkl. Lager-Schritte |
| `app/api/konfigurator/session/route.ts` | Session-API mit allen Actions |

---

## B2B, Consent & Preisanzeige

- `PRICING_NOTICE_B2B`: „Alle Preise in EUR, netto (B2B). zzgl. 19 % MwSt. bei Zahlung in Deutschland.“
- Stripe-Zahlungsbetrag: Netto + 19 % MwSt.
- Rechtliche Seiten: `/impressum`, `/datenschutz`, `/agb` (B2B)
- Consent-Texte: `lib/konfigurator/consent.ts` · E-Mail-Konstanten: `lib/contact-emails.ts`

---

## Tests & Smoke-Check (lokal)

| Befehl | Prüft |
|--------|--------|
| `pnpm build` | Production-Build (Dev-Server vorher stoppen) |
| `npx tsx scripts/test-fulfillment-timing.ts` | Fälligkeitslogik, Packlisten-Termine (Standard/Flex/Kurier) |
| `npx tsx scripts/test-lieferzeit.ts` | Lieferpaket-Vorlauf (Legacy-Shims in `lieferzeit.ts`) |
| `pnpm test:preis-engine` | Preisberechnung |

HTTP-Smoke (nach `pnpm dev`): `/`, `/login`, `/konfigurator`, `/impressum`, `/datenschutz`, `/agb` sollten 200 liefern.

---

## Konsistenz-Checkliste (Implementierung ↔ Doku)

| Regel | Status |
|-------|--------|
| Keine Stk.-Zahlen bei Bänder-/Controller-Verfügbarkeit im Kunden-UI | ✓ |
| Vorlauf < 3 Wochen → Ampel mindestens gelb | ✓ (`SHORT_LEAD_DAYS = 21`) |
| Vorlauf < 14 Tage → separater Liefer-Alert | ✓ |
| Standard/Premium = gleicher Lagerbestand | ✓ (`variante` nur Preis) |
| Controller per `station_typ` + `kanalanzahl`, nicht Namensraten | ✓ |
| Basis ohne ZUGANG = 1 Gerät | ✓ |
| Gruppen-Schieber pro Slot + flexible G-Zuordnung | ✓ |
| Max. 3 physische Lagergruppen pro AG | ✓ (`MAX_PHYSICAL_GROUPS`) |
| Kanalanzahl serverseitig, ≥11 Gruppen → 80 CH Pflicht | ✓ |
| Admin: Stationstyp + Kanalanzahl Pflicht bei neuer Basis/Gruppe | ✓ |
| Lieferpakete mit Vorlauf-Filter statt getrennter Lieferzeit/Lieferart | ✓ |
| Nur LED Armband buchbar; weitere Produkte als Vorschau ausgegraut | ✓ |
| Max. Menge 4.000 Stück (Armband) | ✓ |
| Techniker ab 7 Tagen Vorlauf | ✓ |
| PLZ-Hilfsfunktionen client-sicher (`plz.ts`), Cookie nur serverseitig (`angebot-access.ts`) | ✓ |
| Fulfillment-Fälligkeit + Prioritäts-Karte im Admin | ✓ |
| Versand-Dienstleister bei `versand_beauftragt` (Migration 14) | ✓ |
| Lager-Packlisten A6 (Labels, Checkliste, Übersicht) bei bezahltem Auftrag | ✓ |
| Lagerlabels erst nach vollständiger Zuweisung | ✓ |
| Fulfillment mit Druck: Zusammengepackt vor Bedruckt | ✓ |
| Basis-Seriennummer Pflicht bei Zuweisung | ✓ (Migration 20) |
| Chargen-Split mit Vorschlag im Lager-Panel | ✓ |

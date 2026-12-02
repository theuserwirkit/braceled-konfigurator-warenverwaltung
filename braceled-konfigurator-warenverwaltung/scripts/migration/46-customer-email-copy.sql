-- Replace stock copy and individually reviewed variants matched by hash. Keep other edits and send settings.
WITH revisions (template_key, previous_copy, subject, body) AS (
  VALUES
  ('fulfillment_bedruckt', '3fc83f2492db6becbd98500bde668e3c', $copy$Der Seriendruck ist fertig · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

der Seriendruck für deinen Auftrag {{auftrags_nr}} ist abgeschlossen. Die bedruckten LED-Armbänder gehen jetzt in die Versandvorbereitung.

Sobald die Sendungsverfolgung vorliegt, erhältst du die Angaben zum Versand. Den aktuellen Stand findest du hier:

{{status_url}}$copy$),
  ('fulfillment_ruecksendung_angekommen', 'bd8ba505480ba727950fa1f7dfccbf20', $copy$Deine BraceLED-Rücksendung ist eingegangen · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank. Die Rücksendung zu Auftrag {{auftrags_nr}} ist bei uns eingegangen. Wir gleichen jetzt den Inhalt mit den Rückgabepositionen ab und prüfen den Zustand des Materials.

Den Stand der Rückgabe findest du in deiner Auftragsübersicht:

{{status_url}}$copy$),
  ('fulfillment_verpackt', '36ed8690a07eb8f16e4d6b0c5d110e31', $copy$Dein BraceLED-Auftrag {{auftrags_nr}} ist verpackt$copy$, $copy${{kunde_anrede}}

die Packliste für deinen Auftrag {{auftrags_nr}} ist abgearbeitet. Die LED-Armbänder und das gebuchte Zubehör sind für den Versand vorbereitet.

Sobald die Sendung an den Versanddienstleister übergeben ist, findest du den Stand in deiner Auftragsübersicht:

{{status_url}}$copy$),
  ('fulfillment_versand_beauftragt', '00c68002ccced8b9b0eabf672067da4b', $copy$Versand beauftragt · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

wir haben den Versand für deinen Auftrag {{auftrags_nr}} beauftragt.

{{tracking_info}}

Der Versanddienstleister zeigt den Zustellstatus in der Regel ab dem ersten Scan. Deine Auftragsübersicht findest du hier:

{{status_url}}$copy$),
  ('fulfillment_versandt', 'eb1e94530784c5d215a8875cb58f7d2c', $copy$Deine BraceLED-Sendung ist unterwegs · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

dein Auftrag {{auftrags_nr}} wurde an den Versanddienstleister übergeben.

{{tracking_info}}

Mit der Sendungsnummer kannst du den Zustellstatus beim Versanddienstleister abrufen. Den aktuellen Stand deines BraceLED-Auftrags findest du auch hier:

{{status_url}}$copy$),
  ('fulfillment_vorbereitet', 'd899821e0efc2973e51e81ab674c945d', $copy$Dein BraceLED-Auftrag {{auftrags_nr}} wird vorbereitet$copy$, $copy${{kunde_anrede}}

das Lagerteam hat das Material für deinen Auftrag {{auftrags_nr}} zugeordnet. Als Nächstes stellen wir die LED-Armbänder und das vereinbarte Zubehör für den Versand zusammen.

Den aktuellen Stand findest du in deiner Auftragsübersicht:

{{status_url}}$copy$),
  ('fulfillment_zurueckgepackt', '4ad73bb30d374242b726479214c7241b', $copy$Deine BraceLED-Rückgabe ist abgeschlossen · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

wir haben die Rückgabe zu Auftrag {{auftrags_nr}} geprüft und im Lager erfasst. Vielen Dank, dass du das Material zurückgeschickt hast.

Den Abschlussstatus kannst du hier nachsehen:

{{status_url}}$copy$),
  ('quote_accepted_manual', '556cbb55a291f0bc8c97c6e0187d5fd5', $copy$Deine Annahme ist bestätigt · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Annahme. Wir haben deine Bestätigung für den Auftrag {{auftrags_nr}} erfasst.

Vereinbarter Gesamtbetrag brutto: {{vereinbarter_brutto_eur}}

Wir bereiten deine Rechnung vor. Auf der Rechnung findest du den zu zahlenden Betrag, die Bankverbindung und die Zahlungsfrist. Sobald deine Zahlung eingegangen ist, beginnen wir mit der Vorbereitung.

Den aktuellen Stand findest du in deiner Auftragsübersicht:

{{status_url}}$copy$),
  ('quote_accepted_stripe', '62f7603632ae68b447b2e8068f1b61fc', $copy$Deine Annahme ist bestätigt · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Annahme. Wir haben deine Bestätigung für den Auftrag {{auftrags_nr}} erfasst.

Vereinbarter Gesamtbetrag brutto: {{vereinbarter_brutto_eur}}

Du kannst den Betrag online begleichen. Öffne dazu die Zahlungsseite und entsperre den Zugang bei Bedarf mit der Postleitzahl deiner Firmenadresse.

{{bezahlen_url}}

Bitte bezahle bis zum {{gueltig_bis}}. Nach Eingang der Zahlung bereiten wir deinen Auftrag vor. Sobald deine Rechnung vorliegt, findest du sie in der Auftragsübersicht:

{{status_url}}$copy$),
  ('quote_approved_manual', '0e517462fd381261af144177f5864b20', $copy$Dein BraceLED-Angebot {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Anfrage. Im Anhang findest du unser Angebot {{auftrags_nr}} mit den vereinbarten Leistungen für dein Event.

LED-Armbänder: {{menge}} Stück
Veranstaltung: {{event_datum}}
Angebotssumme netto: {{angebot_netto_eur}}
Mehrwertsteuer: {{angebot_mwst_eur}}
Gesamtbetrag brutto: {{angebot_brutto_eur}}

Wir halten das Material bis zum {{gueltig_bis}} für dich bereit. Öffne das Angebot mit der Postleitzahl deiner Firmenadresse und bestätige es dort, wenn die Angaben passen.

{{annahme_url}}

Nach der Annahme erhältst du deine Rechnung. Darauf stehen die Zahlungsfrist, die Bankverbindung und der Verwendungszweck. Mit dem Zahlungseingang beginnt die Vorbereitung deines Auftrags.$copy$),
  ('quote_approved_stripe', 'c1f2d6cf185ab8a823e1ae5fc65d19be', $copy$Dein BraceLED-Angebot {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Anfrage. Im Anhang findest du unser Angebot {{auftrags_nr}} mit den vereinbarten Leistungen für dein Event.

LED-Armbänder: {{menge}} Stück
Veranstaltung: {{event_datum}}
Angebotssumme netto: {{angebot_netto_eur}}
Mehrwertsteuer: {{angebot_mwst_eur}}
Gesamtbetrag brutto: {{angebot_brutto_eur}}

Wir halten das Material bis zum {{gueltig_bis}} für dich bereit. Öffne das Angebot mit der Postleitzahl deiner Firmenadresse und bestätige es dort, wenn die Angaben passen.

{{annahme_url}}

Nach der Annahme kannst du online bezahlen. Der Gesamtbetrag enthält alle im Angebots-PDF ausgewiesenen Positionen. Mit dem Zahlungseingang beginnt die Vorbereitung deines Auftrags.$copy$),
  ('quote_cancelled', 'df84895be851f71a68a498d5275bea45', $copy$Dein BraceLED-Auftrag {{auftrags_nr}} wurde storniert$copy$, $copy${{kunde_anrede}}

dein Auftrag {{auftrags_nr}} wurde storniert. Das Material für diesen Auftrag wird freigegeben.

{{ablehnungsgrund}}

Wenn du eine Rückfrage zur Stornierung hast oder eine neue Anfrage stellen möchtest, erreichst du uns unter info@wirkung-digital.de. Nenne bitte deine Referenz {{auftrags_nr}}.$copy$),
  ('quote_paid', 'bc52b081b88b4558891b830c4e14b23a', $copy$Zahlung bestätigt · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank. Wir haben deine Zahlung für den Auftrag {{auftrags_nr}} erhalten. Unser Team bereitet jetzt die LED-Armbänder und das gebuchte Zubehör für dein Event vor.

{{zahlungsnotiz}}Falls ein Probedruck zur Freigabe ansteht, erhältst du das Foto mit einem Link zur Freigabe. Den aktuellen Stand und verfügbare Dokumente findest du in deiner Auftragsübersicht:

{{status_url}}$copy$),
  ('quote_rejected', '836874bcaca4746ec416a0cb8239741b', $copy$Rückmeldung zu deiner BraceLED-Anfrage {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Anfrage. Wir können sie in der gewünschten Form leider nicht bestätigen.

{{ablehnungsgrund}}

Wenn für dein Event eine andere Menge, Ausführung oder Lieferzeit infrage kommt, schreib uns gern an info@wirkung-digital.de. Nenne bitte deine Referenz {{auftrags_nr}}, damit wir die Anfrage zuordnen können.$copy$),
  ('fulfillment_bedruckt', 'a457ee828445e3405f10c05b2d9cee4f', $copy$Der Seriendruck ist fertig · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

der Seriendruck für deinen Auftrag {{auftrags_nr}} ist abgeschlossen. Die bedruckten LED-Armbänder gehen jetzt in die Versandvorbereitung.

{{kommentar}}

Sobald die Sendungsverfolgung vorliegt, erhältst du die Angaben zum Versand. Den aktuellen Stand findest du hier:

{{status_url}}

Bei technischen Fragen erreichst du uns unter tech@wirkung-digital.de.$copy$),
  ('quote_cancelled', '02efb223f45a32805e247defc52f5dc4', $copy$Dein BraceLED-Auftrag {{auftrags_nr}} wurde storniert$copy$, $copy${{kunde_anrede}}

dein Auftrag {{auftrags_nr}} wurde storniert. Wir geben die Lagerreservierung für diesen Auftrag frei.

{{ablehnungsgrund}}

Bei Rückfragen zur Stornierung oder für eine neue Anfrage erreichst du uns unter tech@wirkung-digital.de. Nenne bitte deine Referenz {{auftrags_nr}}.$copy$),
  ('quote_paid', '34cb8971fc99885466f8e12ea3783d4e', $copy$Zahlung bestätigt · {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank. Wir haben deine Zahlung für den Auftrag {{auftrags_nr}} erhalten. Unser Team bereitet die LED-Armbänder und das gebuchte Zubehör für dein Event vor.

{{zahlungsnotiz}}Falls ein Probedruck zur Freigabe ansteht, erhältst du das Foto mit dem Freigabelink. Den aktuellen Stand und verfügbare Dokumente findest du in deiner Auftragsübersicht. Für den Zugang brauchst du die Postleitzahl deiner Firmenadresse.

{{status_url}}

Bei technischen Fragen erreichst du uns unter tech@wirkung-digital.de.$copy$),
  ('quote_rejected', '6590f795fe694639d9f1703b5e3f2c64', $copy$Rückmeldung zu deiner BraceLED-Anfrage {{auftrags_nr}}$copy$, $copy${{kunde_anrede}}

vielen Dank für deine Anfrage {{auftrags_nr}}. Wir können das gewünschte Angebot in dieser Form nicht bestätigen.

{{ablehnungsgrund}}

Wenn für dein Event eine andere Menge, Ausführung oder Lieferzeit infrage kommt, prüfen wir gern eine Alternative. Schreib uns an tech@wirkung-digital.de und nenne deine Referenz {{auftrags_nr}}.$copy$)
)
UPDATE email_templates AS template
SET subject = revisions.subject, body = revisions.body, updated_at = NOW()
FROM revisions
WHERE template.template_key = revisions.template_key
  AND md5(template.subject || E'\n' || template.body) = revisions.previous_copy;

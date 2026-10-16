# Issue #35: Upgrade- und Rollback-Plan für Phase 2

**Nur zur unabhängigen Prüfung. Keine Ausführungsfreigabe. Kein Deployment.**

Diese bereinigte Fassung basiert auf dem lokalen Phase-1-Plancommit
`f5563d3e2468041ec1bec339e988a201d38ae147` und dem aktuellen `main`
`49baf54c3ece81e8dda360021d3824023487b9d3` aus
[PR #34](https://github.com/josecruset/wirtschaft/pull/34).
Sie dient der unabhängigen ChatGPT-Prüfung vor einer Entscheidung zu
[Issue #35](https://github.com/josecruset/wirtschaft/issues/35).
Der PR veröffentlicht ausschließlich dieses Dokument; keine Laufzeitdatei wird
geändert oder installiert. Issue #35 bleibt offen.

## 1. Sicherheitsvertrag und Korrekturen gegenüber dem lokalen Plan

Der spätere Rollout muss alle folgenden Invarianten erfüllen; ist eine nicht
nachweisbar, wird nicht begonnen oder sicher angehalten:

- Die bestehende temporäre Sperre aller lokalen Verschiebe-/Löschrotation bleibt
  ohne Unterbrechung wirksam: alte gesperrte Version direkt gegen die endgültige
  neue gesperrte Version tauschen. Niemals erst ungeschütztes main installieren.
- Alle alten Archive, Quittungen und Restore-Belege bleiben unter ihren bisherigen
  Namen und mit unveränderten Bytes erhalten. Keine Umbenennung, Überschreibung,
  Löschung, neue Bedeutung alter Quittungen oder Rückdatierung von Erfolgen.
- Neue Sitzungen und echte neue Erfolge werden separat und dauerhaft aufgezeichnet.
  Kein Legacy-Fallback und kein Zurücksetzen von verbrauchten Sitzungen/Ergebnissen.
- Nur die Wirtschaft-Betriebsdateien und zeitweilig die eigenen neuen Starts sind
  im Umfang. Andere Container, Jobs, Hooks, Zeitpläne, Proxy/DNS und Secrets bleiben
  unverändert. Kein Shared-Duplicati-Update/-Neustart, keine globale Pause.
- Required-/After-Hooks, beide Producer und systemd-Cleanup werden als ein
  konsistenter Satz umgestellt. Kein eigener Capture/Transfer mit Mischversionen.
- Nach einem Abbruch werden ausschließlich zuvor laufende eigene api/worker-
  Container anhand ihrer exakten IDs, Compose-Projekt-/Service-Labels und des
  geschützten Recoveryzustands gestartet. Keine Neuerstellung, keine fremden
  oder ursprünglich gestoppten Container starten.
- Storage-Timer, Altersprüfung und Alarme bleiben auch bei Vorbereitung, Fehler,
  gesperrtem Betrieb und Rollback aktiv. Keine Unterdrückung echter Altersalarme.
- Rollback führt niemals zur ungeschützten Rotation zurück; gegebenenfalls bleiben
  eigene Capture-/Transferstarts gesperrt, während Monitor und Alarme weiterlaufen.

**Korrektur 1:** Der lokale Plan schlug die Umbenennung des Legacy-Ledgers vor.
Diese Veröffentlichung verwirft sie. Das vorhandene `offsite-receipts.json`
bleibt unverändert an Ort und Stelle. Die neue Variante verwendet ausschließlich
`offsite-receipts-v2.json`; genauer prüfpflichtiger Aufsatz in Abschnitt 4.

**Korrektur 2:** Ein neuer unabhängiger Restore schreibt einen neuen eindeutig
benannten Bericht im geschützten Nachweispaket. Der vorhandene
`independent-offsite-proof.json` wird weder ersetzt noch erneut als frischer
Bootstrap-Beleg verwendet. `accept-restore` ist während dieser Upgrade-Abnahme
nicht vorgesehen. Für alte Dateien in local entsteht keine Rotationsberechtigung.

**Korrektur 3:** Die im lokalen Plan genannten 18:00–19:30 Uhr am 16.10.2026
waren ein Vorschlag, keine Freigabe. Hier wird kein Termin reserviert: Nach Review
sind ein zukünftiges konkretes 90-Minuten-Fenster und DDL-/Rollenruhe zu genehmigen.

**Korrektur 4:** Nach neu geschriebenem Session-/Recoveryzustand ist der alte
Producer kein unbedenkliches Rollbackziel. Bei ungeklärtem Zustand bleibt die
passende neue Recovery-Version installiert; siehe Abschnitt 8.

## 2. Evidenzbasis und redigierter Ausgangszustand

Der [unabhängige Source-Review](https://github.com/josecruset/wirtschaft/pull/34#pullrequestreview-5548363265)
und die [erfolgreiche main-CI](https://github.com/josecruset/wirtschaft/actions/runs/38909191554)
beziehen sich auf die P1-Korrektur. Die CI umfasst Workspace, PostgreSQL, OpenAPI,
Compose/Browser, TLS/Backup/Restore sowie echte systemd-Signaltests mit Fake-Docker
und Duplicati-2.2-Sitzungsübergaben an synthetischen lokalen Daten. Sie beweist
keinen neuen echten SFTP-/PostgreSQL-Restore des installierten Portals und prüft
noch nicht den in diesem Dokument vorgeschlagenen zusätzlichen Aufsatz.

Phase 1 las am **16.10.2026, 15:51–15:57 Europe/Madrid** den Hostbestand:

- Temporäre lokale Rotation gesperrt; drei Archive erhalten: eines in ready,
  zwei in local, pending leer. Private SHA-/Inode-/mtime-Inventur vorhanden.
- Beide Producer-Units inaktiv, noch ohne ExecStopPost und mit 90-s-Stopbudget.
  Keine sichtbaren Producer-/Hookprozesse, offenen Active-/Pending-/Recovery-
  Marker oder neuen Sessionmanifeste. Die richtige Duplicati-UI zeigte zusätzlich
  alle Jobs im Leerlauf. Keine Transferfreiheit allein aus PID oder Alter ableiten.
- Eigene Timer 02:35/03:00, eigener Duplicati-Job 03:00, fremder Offsite-Job 05:30;
  Bezug jeweils Europe/Madrid. Storage-Timer alle 15 Minuten aktiv, regulärer Lauf
  15:53:01 meldete ok. Quelle nur das fertige eigene ready-Verzeichnis.
- Alle 37 Container, erhobenen Jobmetadaten, Archive und geschützten Nachweise
  blieben zwischen beiden Inventuren unverändert. Vor jeder späteren Ausführung
  ist eine neue Baseline erforderlich; diese Angaben sind keine heutige Dauerzusage.
- Rechte und dedizierter SFTP-Zugang mit Host-Key-Prüfung wurden lesend geprüft;
  Kapazität/Inodes lagen oberhalb der Warnschwellen. Keine garantierte Quota.
- Das laufende App-Release bleibt unverändert. `release.env`, App-Images,
  Operator, DB-Migrationen und Datenvolumes gehören nicht zum Betriebsdatei-Upgrade.
  Der neue Producer muss weiterhin das tatsächlich laufende App-Release verwenden.

Anonymisiert sind Hostadressen, lokale Benutzerpfade, physische Shared-Mount-
Pfade, Container-IDs, Backupnamen/-inhalte, Zielkonten, Fingerprints, genaue
Kapazitätswerte und fremde Projektkonfiguration. Quell-/Toolhashes und eigene
vertragliche Installationspfade bleiben für den Review erhalten. Rohinventuren,
UI-Bilder, komplette Job-Recovery-Einstellungen und Schlüssel verbleiben beim
Eigentümer außerhalb Git. Nichts davon wird als PR-Anhang hochgeladen.

## 3. Exakte geplante Änderungen

`<HOOKS_HOST_DIR>` bezeichnet ausschließlich das bereits vorhandene Hostverzeichnis,
das im Duplicati-Container als `/scripts` eingebunden ist. Es wird vor Ort geschützt
zugeordnet; kein neuer Mount und keine Änderung am gemeinsamen Verzeichnis.

| Eigenes Ziel | Installierter SHA256 laut Phase 1 | Geplanter SHA256 | Aktion erst nach Freigabe |
| --- | --- | --- | --- |
| `/srv/wirtschaft/bin/backup_maintenance.py` | `9c87b6cbce74f3bacfb0d4d7e1d1209f8f80282f2ec523c21b04109e8d8ba1ff` | `0e3fdba19d8401145297d63a0c8f9da6d7058d63fed214b03ea0354b55a5e962` | Ersetzen: main + geprüfter Schutz-/Ledger-Aufsatz |
| `/srv/wirtschaft/bin/produce-backup.py` | `9f66119af11b5b92f639a9336928d8f4f8f803936ab00635d2f51abb8b765ce6` | `6584813dd626798a5f507d993d625ff55d32eec35f0e43f66da4b2b2982a10b9` | Ersetzen |
| `/etc/systemd/system/wirtschaft-backup.service` | `20d890c84a9ba81e8dbc7298e7157df8bea0b085c3a758ec663f82f502beb2ae` | `6d8b37171ff1b356547bc6035d2d49b99e013ee4eef84eda60f30fcf7090a155` | Ersetzen + daemon-reload |
| `/etc/systemd/system/wirtschaft-backup-fallback.service` | `fd1d078f66099745c6d9490ac170054e84485af40381a94cf982e5a3d7e19825` | `8ac652953714da640f637b10d27c34af12c89ace2cc5ed42768997360f629b0c` | Ersetzen + daemon-reload |
| `<HOOKS_HOST_DIR>/wirtschaft-before-required.sh` | `1d3ef630b28cd37cc23656ed4e51fb2143ee3b504672fd1492f5e571cc9d812c` | `1d3ef630b28cd37cc23656ed4e51fb2143ee3b504672fd1492f5e571cc9d812c` | Bytegleich: erhalten |
| `<HOOKS_HOST_DIR>/wirtschaft-after.sh` | `6d229abcb31ab6d1de87358b2f762fc06b2847a9bbd080d2550b8766d3828654` | `6d229abcb31ab6d1de87358b2f762fc06b2847a9bbd080d2550b8766d3828654` | Bytegleich: erhalten |
| `/etc/systemd/system/wirtschaft-backup-storage.service` | `45bb5737834a2e5d13c36543dd80d938dc6b6e6057056960e351dda69da7680b` | `45bb5737834a2e5d13c36543dd80d938dc6b6e6057056960e351dda69da7680b` | Bytegleich: erhalten |
| `/etc/systemd/system/wirtschaft-backup-storage.timer` | `7185caec8fa8eb2ccfac5fd59ddd851d745134a3697a1b77fc4e5f7b4ff1da7e` | `7185caec8fa8eb2ccfac5fd59ddd851d745134a3697a1b77fc4e5f7b4ff1da7e` | Bytegleich: erhalten |

Der reine main-Hash der Wartungsdatei lautet
`eb07d4e1133ef50166b468efd146a5280719c7df92f6fbe7e3fb380e2fb9c2c6`.
**Er ist ausdrücklich kein erlaubter aktiver Zielhash dieses Upgrades.**
Der in der Tabelle genannte neue Hash gilt nur für main mit dem vollständigen
Aufsatz aus Abschnitt 4. Der frühere reine Guard-Vorschlag `1b9717fe…` aus Phase 1
ist durch die Ledger-Korrektur überholt und ebenfalls kein Zielhash dieses Plans.

### systemd und Producer

Die gepinnten Quellen sind [Producer](../../deployment/produce-backup.py),
[Haupt-Unit](../../deployment/wirtschaft-backup.service),
[Fallback-Unit](../../deployment/wirtschaft-backup-fallback.service) und
[Wartungsmodul](../../deployment/backup_maintenance.py).
Beide Unitdateien werden ohne sonstige Inhaltsänderung übernommen:

| Direktive | wirtschaft-backup.service | wirtschaft-backup-fallback.service |
| --- | --- | --- |
| ExecStart | `/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py` | `/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py --fallback` |
| ExecStopPost (neu) | `/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py --resume-only` | identisch |
| TimeoutStartSec | `15min` | `15min` |
| TimeoutStopSec | `180` statt `90` | `180` statt `90` |
| KillSignal / KillMode | `SIGTERM` / `control-group` | identisch |
| User / UMask | `root` / `0077` | identisch |
| OnFailure | `wirtschaft-backup-alert.service` | identisch |

Weitere Direktiven bleiben exakt wie in den gepinnten Quelldateien, insbesondere
Docker-Abhängigkeit und Nice/I/O-Priorität. Beide Units brauchen nach dem
vollständigen Austausch `daemon-reload`, Syntaxprüfung und Prüfung der geladenen
Properties. Der Reload allein startet keine Dienste. Storage-Units und die zwei
Kalender-Timer sind zu erhalten, nicht neu zu installieren oder neu zu starten.

`produce-backup.py` aus main erhält keinen weiteren Aufsatz. Es bindet Recovery
an Invocation, Konfiguration und exakte zuvor laufende api/worker-IDs. Zustand wird
vor dem Stop persistiert. TERM/INT beenden/reapen Child-Gruppen; ExecStopPost deckt
auch Timeout/SIGKILL ab. Wiederanlauf ist idempotent, Label-/ID-geprüft und
zeitbegrenzt; Fehler behalten den Recoveryzustand und sperren neue Captures.
Work-Deadline 540 s, Backup 300 s, Verify 120 s, Recovery bis 150 s; die Units
lassen 15 min Start und separat 180 s Stop. Host-/Dockerfehler bleiben ein Risiko,
kein Zeitlimit ist eine Zusage garantierter Wiederherstellung.

Module/Unitdateien root:root 0600, eigene private Verzeichnisse 0700, Hooks 0700.
Der vorhandene gemeinsame Hook-Elternordner behält seine vorhandenen Rechte;
keine rekursive Rechteänderung. Keine neuen Secret-Dateien oder Abhängigkeiten.

### Duplicati-Hooks und Konfiguration

Der vorhandene Runtime-Digest aus der Source-Testreferenz
`deployment/test_duplicati_session.py` bleibt unverändert. Keine Container-
Aktualisierung und kein Pull. Die Hooks sind bereits bytegleich mit main:

`/scripts/wirtschaft-before-required.sh`:

```sh
#!/bin/sh
set -eu
/usr/bin/python3 /scripts/wirtschaft-before-required.py
exec /usr/bin/python3 /source/srv/wirtschaft/bin/backup_maintenance.py before --host-prefix /source
```

`/scripts/wirtschaft-after.sh`:

```sh
#!/bin/sh
set -eu
exec /usr/bin/python3 /source/srv/wirtschaft/bin/backup_maintenance.py after --host-prefix /source
```

Sie werden gemeinsam gesichert/hashgeprüft, aber nicht unnötig überschrieben.
Der vorhandene Python-Preflight bleibt unverändert: Frische, Release, Hash und
vollständige Archivauthentifizierung bleiben obligatorisch. Der normale Before-
Hook bleibt `/scripts/wirtschaft-noop.sh`; Mailhelfer und Alarm-Unit bleiben gleich.

Nur der eigene Job ist für einen zeitweiligen Schedule-Eingriff vorgesehen:

| Option / Einstellung | Dauerhaftes Soll |
| --- | --- |
| Gespeicherter Job-/backup-name | `Wirtschaft-Staging`, ohne Session-Suffix |
| Source | `/source/var/backups/wirtschaft/ready/` |
| run-script-before-required | `/scripts/wirtschaft-before-required.sh` |
| run-script-before | `/scripts/wirtschaft-noop.sh` |
| run-script-after | `/scripts/wirtschaft-after.sh` |
| run-script-result-output-format | `Json` |
| run-script-timeout | `10m`, unverändert; Budget vor echtem Lauf prüfen |
| send-mail-level / any-operation | `Warning,Error,Fatal` / `false`, unverändert |
| SFTP/AES/Host-Key/Quellenfilter/Retention | Bestehende Werte unverändert; keine Veröffentlichung |
| Eigener Schedule | Nur im genehmigten Fenster aussetzen, danach exakt aus Baseline zurücksetzen |

Je Operation gibt nur der Required-Hook
`--backup-name=Wirtschaft-Staging:<session-id>` aus; der After-Hook prüft genau
diese Identität. Nie einen Sessionnamen als gespeicherte Joboption setzen.
Keine direkten SQLite-Schreibzugriffe, keine allgemeinen Shared-Pre/Post-Hooks,
keine globalen Defaults oder Zeitplanänderungen an anderen Jobs.

### Neue Datenpfade ohne Änderung historischer Belege

Das neue `offsite-receipts-v2.json` liegt im bestehenden privaten Wirtschaft-
Evidenzverzeichnis. Bei Abwesenheit ist der vertrauenswürdige Bestand leer;
**kein Zurückfallen auf Legacy-Receipts**. Neu verbuchte Sessions, konsumierte
Result-SHA und Dateiquittungen committen wie in main gemeinsam atomar in v2.
Ein bereits vorhandenes unerwartetes v2-Ledger ist ein Stopgrund; nie leeren.
Alle vier Literalverwendungen des Ledgernamens werden zusammen geändert, auch
im vorerst unerreichbaren Rotationspfad und im Bootstrap-Code.

Der bestehende historische Proof bleibt an Ort und Stelle. Neue unabhängige
Restore-Ergebnisse erhalten eigene neue Namen im geschützten Nachweispaket;
kein `accept-restore` während Phase 2 und kein Austausch des alten Proofs.
Neue bestätigte Transfers dürfen neue v2-Einträge erzeugen. Ein regulärer neuer
Capture darf ein zusätzliches Archiv und seinen normalen Latest-Marker erzeugen;
die bisher referenzierten Archivdateien und historischen Quittungen/Restore-
Belege bleiben unverändert. Der vorherige Latest-Zustand wird vorher zusätzlich
gesichert. Der alte `last-rotation.json` wird durch den Guard nicht fortgeschrieben.

Die neue Monitor-Leseseite nutzt dieselbe v2-Quelle wie die Hooks. Bis zum ersten
wirklichen neuen Erfolg darf sie einen Altersalarm auslösen; alten Erfolg nicht
als neuen Nachweis kopieren und Alarmierung nicht unterdrücken. Speicher-/Inode-
Schwellen, Messweg, Teststatus-Trennung und Drosselung bleiben unverändert.

## 4. Vollständiger prüfpflichtiger Aufsatz auf main

main hat keinen Rotations-Abschaltschalter. Schutz nur auf `rotate()` wäre falsch:
`prepare`, `confirm` und `accept_restore` rufen unmittelbar `_rotate()` auf.
Der Rücksprung muss nach deren vorhandener Active-/Inventur-/Latest-/Duplikat-
Validierung und vor jeder Änderung liegen. Er hat kein Ablaufdatum und keinen
aktivierbaren Environment-Schalter.

Der folgende vollständige Diff ist ein **Dokumentationsvorschlag**, keine installierte
oder in diesem PR implementierte Laufzeitänderung. Er erzeugt aus der exakt
gepinnten UTF-8-Quelldatei (unveränderte Newlines) den Zielhash
`0e3fdba19d8401145297d63a0c8f9da6d7058d63fed214b03ea0354b55a5e962`. Vor Phase 2 separat unabhängig prüfen und im isolierten
Linux-/Duplicati-/systemd-Test nachweisen. Die unveränderte main-CI deckt ihn
nicht ab. Bei anderer Basis, anderem Diff oder anderem Hash STOPP.

```diff
--- a/deployment/backup_maintenance.py
+++ b/deployment/backup_maintenance.py
@@ -158 +158 @@
-        p = self.evidence / "offsite-receipts.json"
+        p = self.evidence / "offsite-receipts-v2.json"
@@ -174,0 +175,6 @@
+        # TEMPORARY CONTAINMENT: issue #35; rotation requires separate approval.
+        # Keep session, lock, inventory and latest-integrity validation intact.
+        # No environment switch or expiring marker can re-enable rotation.
+        return {"at": now().isoformat(), "moved": [], "deleted": [],
+                "protectedLatest": latest, "rotationDisabled": True,
+                "reason": "issue35-upgrade-pending-separate-rotation-approval"}
@@ -201 +207 @@
-        atomic_json(self.evidence / "offsite-receipts.json", receipts)
+        atomic_json(self.evidence / "offsite-receipts-v2.json", receipts)
@@ -258 +264 @@
-            atomic_json(self.evidence / "offsite-receipts.json", receipts)
+            atomic_json(self.evidence / "offsite-receipts-v2.json", receipts)
@@ -284 +290 @@
-            atomic_json(self.evidence / "offsite-receipts.json", receipts)
+            atomic_json(self.evidence / "offsite-receipts-v2.json", receipts)
```

Für den späteren Installer gilt: Der aktive Pfad darf niemals zwischenzeitlich
den ungeschützten main-Inhalt enthalten. Nur die vollständig vorab geprüfte Datei
mit obigem Hash darf per atomarem Rename die alte gesperrte Datei ersetzen.
Original sichern, Zielrechte/hash/Guard im Host und Container nachlesen, bevor
irgendein eigener Capture/Transfer wieder zugelassen wird. Wenn das nicht
gewährleistet ist, bleibt die alte gesperrte Version unangetastet.

## 5. Gates, Fenster und genauer Rolloutablauf

**Alle folgenden Schritte sind Zukunftsplan. Jetzt wird keiner auf staging ausgeführt.**
Erst unabhängiger ChatGPT-Review dieses Plan-PRs und des Aufsatzes, isolierte
Linux-Validierung der vollständigen Kombination und ausdrückliche Betreiberfreigabe
mit konkretem zukünftigen Datum/Start/Ende erlauben Host-Mutation. Vorgesehen sind
90 Minuten außerhalb 02:35/03:00/05:30, mit kurzer eigener API-/Worker-Pause nur
für Capture. DDL, Rollen, Passwörter, GRANTs und Migrationen an Wirtschaft sind
während Capture administrativ auszuschließen. Das tägliche frühere Wartungsfenster
ist keine automatische Genehmigung eines zusätzlichen Tageslaufs.

1. **Private Baseline frisch lesen.** Commit/CI, vier Zielhashes und alle zu
   erhaltenden eigenen Hooks/Units, Mount-/Rechte-Lesesicht, tatsächliches App-
   Release, vorher laufende eigene Writer-IDs/Labels/Health, alle Container und
   nichtgeheime Job-/Schedule-Metadaten aufnehmen. Platz/Inodes, dedizierten
   Zielzugang, unabhängige Recoverymittel und Alarmgesundheit prüfen. Drift
   erfordert neuen Planabgleich. Kein Importer darf aktiv sein.
2. **Laufende Vorgänge enden lassen.** Eigene Units, aktuelle Duplicati-Aufgaben,
   alle zugehörigen Hookprozesse und Marker gemeinsam prüfen. Nichts abbrechen,
   keine PID-/Zeitheuristik. Unbekannter Vorgang oder Ende außerhalb des Fensters:
   nicht upgraden. Fremde Aktivitäten nicht verändern.
3. **Nur neue eigene Starts aussetzen.** Nur die zwei Producer-Timer stoppen,
   nicht laufende Services; nur den eigenen Duplicati-Schedule aussetzen, keine
   globale Pause. Ursprünglichen Enabled-/Active-/Schedule-Zustand vollständig
   geschützt sichern. Unmittelbar danach erneut Idle bestätigen: ein Start
   könnte zwischen Prüfung und Pause erfolgt sein. Monitor/Alarme laufen weiter.
4. **Marker-Gate und vollständige Sicherung.** Bei Active-/Pending-/Resume-
   Zustand oder unbekanntem Session-/v2-Ledger STOPP; keine Alter-/PID-Bereinigung.
   Offline-Reconciliation verlangt separate dokumentierte menschliche Entscheidung
   nach Ende aller Leser/Hooks, Inventurprüfung und Sicherung aller Zustände.
   Unterbrochene Sessions bekommen keine Erfolgsquittung. Sämtliche betroffenen
   Originalskripte/Units/Drop-ins, eigene Job-Recoveryeinstellungen, Zeitpläne,
   Release-Fingerprint und Evidence außerhalb Git 0700/0600 hashverifiziert
   zusätzlich sichern; bestehende Originale/Archive bleiben an ihrem Ort.
5. **Vorbereiteten Satz gemeinsam tauschen.** Beide Producer inaktiv halten,
   bestehende Lockdatei nicht ersetzen/unlinken; gemeinsamen Producer-Lock nur
   im kurzen kritischen Abschnitt exklusiv halten. Andernfalls STOPP. Vier
   vorbereitete eigene Dateien gleichen Dateisystems mit korrekten Rechten,
   fsync und Hash je Datei atomar ersetzen; niemals main ungeschützt installieren.
   Alle Dateien müssen vollständig passen, bevor neue Starts erlaubt werden.
   Mehrere Renames sind keine Transaktion: die gesperrten Ausführungspfade und
   der Lock sind zwingend. Shellhooks bleiben bytegleich. Legacy-Receipts und
   Proofs werden nicht einmal umbenannt. Lock vor Capture wieder freigeben.
6. **Monitor erhalten und Definitionen prüfen.** Storage-Timer nicht stoppen.
   Ein Monitor kann im kurzen Lockabschnitt `deferred` melden. Import darf nur
   einen vollständigen alten oder neuen Modulinhalt sehen. Ein schon laufender
   alter Monitor darf natürlich enden; neue v2-Aussagen erst aus dem neuen
   Monitor ableiten. Nach vollständigem Tausch einmal daemon-reload, eigene
   Units mit systemd-analyze verify prüfen und beide geladenen Producer-
   Properties gegen Abschnitt 3 vergleichen. Container-Lesesicht exakt hashen,
   keinen Shared-Container neu starten. Nächsten tatsächlichen Monitorlauf prüfen.
7. **Isolierte Sicherheitsnachweise abschließen.** Den geprüften kompletten Satz
   mit Rotationsguard/v2 und tatsächlichen systemd-/Duplicati-Versionen auf
   synthetischen Fixtures prüfen: beide Units/TERM/Timeout/SIGKILL, teilweiser
   Stop, fremde/ursprünglich gestoppte Container, Retryfehler, parallele Sitzung,
   Datei-/Inodeänderung, falsche Session, Replay und Ledger-Commit-Crash. Keine
   Fehler-/Kill-Experimente an der echten DB. Diese Ergebnisse müssen vor dem
   ersten echten Capture vorliegen; wesentliche Vorbereitung bereits vor Schritt 1.
8. **Echte Aufnahme im genehmigten Fenster.** Die eigene temporäre Acceptance-
   Unit aus Abschnitt 6 mit systemd prüfen/starten. Kein ungeschützter direkter
   Shelllauf. Anfangs-IDs und Invocation festhalten; nach Backup/Authentifizierung
   nur atomare zusätzliche Archivpublikation akzeptieren, exakte vorher laufende
   Writer gesund, passender Recoverybeleg, kein offener Resumezustand. Aktuellen
   Hash und unveränderte bisherige Archive prüfen; Fehler bedeutet keine Abnahme.
9. **Eigener tatsächlicher SFTP-/AES-Lauf.** Bei weiter ausgesetztem automatischem
   Schedule nur den eigenen Job kontrolliert starten. Der Preflight verlangt
   ein höchstens 45-min-altes verifiziertes Archiv: direkt an Capture anschließen.
   Active-ID, create-once Manifest, Operation-ID, komplette reservierte Inventur
   und Once-only-v2-Commit beobachten. Zweite Vorbereitung darf während Transfer
   nichts mutieren. Keine Dry-run-/Warning-/interrupted-Ergebnisse akzeptieren.
   Danach müssen genau diese neue Session konsumiert und die Reservierung
   regulär aufgehoben sein. Original-Ledger/Proof/Archive erneut hashen.
   Das 10-min-Hookbudget muss reichen: alter Preflight kann bis 300 s warten und
   330 s prüfen. Bei Frische-/Budgetproblem stoppen, nicht Prüfungen auslassen.
10. **Unabhängiger Restore.** Mit separat verwahrten Recoverymitteln einen neuen
    isolierten Duplicati-Katalog aus dem echten verschlüsselten SFTP-Ziel aufbauen,
    keine lokalen Quellblöcke; aktuelle und zur Bewertung benötigte historische
    Versionen zurückholen. Pro Archiv Remote-Version, Bytes und Hash nachweisen.
    Neues isoliertes PostgreSQL aus echter Projektaufnahme wiederherstellen;
    Rollen/Attribute/Mitgliedschaften, Eigentümer, ACL/RLS, Migrationsledger,
    Relationen/Zählwerte/Inhaltsprüfsummen und Lesbarkeit vergleichen. Bestehende
    DB/Volumes unangetastet. Restore vorzugsweise außerhalb staging auf einer
    eigenen freigegebenen Instanz mit gepinntem Image. Zusätzliche shared Last
    bedarf Ressourcenplan/-limits; bei unklarer Reserve nicht dort testen.
    Neuer eindeutig benannter Bericht, historischer Proof unverändert; kein
    Bootstrap und keine lokale Rotation. Unbestätigte Dateien bleiben erhalten.
11. **Abnahme und selektive Wiederaufnahme.** Checkliste aus Abschnitt 7 vollständig
    belegen. Nur zuvor aktive eigene Timer/Schedule in exakt ursprünglichen
    Zustand zurücksetzen; nächsten 02:35-/03:00-Madrid-Termin sichtbar prüfen.
    Kein ursprünglich deaktivierter Job wird aktiviert; fremder 05:30-Job bleibt
    unverändert. Normale spätere Nachtläufe getrennt beobachten, keinen Erfolg
    vorwegnehmen. Bei Fehlern eigene neue Starts gesperrt, Monitor/Alarme aktiv.
12. **Separater Stop vor Rotation.** Guard auch nach erfolgreicher Abnahme behalten.
    Speicherwachstum überwachen. Jede spätere Rotation erfordert neue ausdrückliche
    Freigabe, unabhängig verifizierte Berechtigung je betroffenem Archiv und ein
    erneut geprüftes Hashmanifest. Kein Ablaufdatum, kein automatischer Guard-
    Entfall bei erfolgreichem Restore, PR-Merge oder Fensterende.

## 6. Eigene temporäre Acceptance-Unit – nur nach späterer Freigabe

Diese zusätzliche Unit ist Teil des zu prüfenden Phase-2-Manifests, nicht im Host
installiert. Sie verändert keine der vorhandenen beiden Producer-Units und wird
nur bei gleichzeitig ausgesetzten eigenen Zeitplänen und klarem Idle verwendet.

```ini
[Unit]
Description=Wirtschaft issue35 controlled backup acceptance
After=docker.service
Requires=docker.service
OnFailure=wirtschaft-backup-alert.service

[Service]
Type=oneshot
User=root
UMask=0077
ExecStart=/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py --initial-acceptance
ExecStopPost=/usr/bin/python3 /srv/wirtschaft/bin/produce-backup.py --resume-only
TimeoutStartSec=15min
TimeoutStopSec=180
KillSignal=SIGTERM
KillMode=control-group
Nice=10
IOSchedulingClass=best-effort
IOSchedulingPriority=7
```

Name `wirtschaft-backup-acceptance-issue35.service`; keine automatische Aktivierung
oder Timerverknüpfung. Syntax vor Start prüfen. Für Rücknahme nur diese eigene
temporäre Definition nach vollständig abgeschlossener Recovery entfernen; keine
laufende Unit stoppen oder Cleanupdefinition entfernen, solange sie benötigt wird.
Die späteren Installer-/Unit-/Hashartefakte brauchen vor dem Fenster einen eigenen
Review; die hier gedruckte Konfiguration ist kein bereits gebautes Deploymentpaket.

## 7. Verifikation und verbindliche Abnahmekriterien

| Gate | Objektiver Nachweis | Stopgrund |
| --- | --- | --- |
| Freigabe/Basis | Unabhängiger Plan-/Aufsatzreview, geprüfter Commit und Zukunftsfenster mit DDL-/Rollenruhe | Nur generisches Go, geänderter main oder fehlendes Hashmanifest |
| Ruhe | UI/API-Aufgaben plus eigene Units/Hooks und Marker; gemeinsame Lockdatei intakt | Aktiver/unbekannter Leser, Recovery, Orphan, nicht erklärbarer v2-Bestand |
| Rotationsschutz | Exakter Guard-Zielhash auf Host und Container; alle `_rotate`-Caller; isolierte wiederholte No-ops unter Hook/Bootstrap/Umgebungs-/Fehlerfällen | Ungeschützter Zwischenstand, falscher Hash, Mutation eines vorhandenen Archivs |
| Historie | Vor-/Nachhervergleich alter Archive, Legacy-Receipt und Restore-/Rotationsbelege: Hash, Größe, Name, Inode/mtime/Rechte identisch | Jede unerklärte Änderung, auch Umbenennung oder historischer Bootstrap |
| Session | Einmalige ID, unveränderliche vollständige Inventur, genaue Hookbindung; korrekter v2-Commit, frischer Replay abgewiesen | Zuordnung über neueste Pendingdatei, falsches/zweites Ergebnis, Restreservierung |
| Wiederanlauf | Beide Units geladen mit ExecStopPost/180 s; synthetische Signaltests; echte vorherige IDs/Labels gesund, Recovery beendet | Fremde/ursprünglich gestoppte Container gestartet, neue IDs oder Recoveryfehler |
| Echter Backupweg | Zusätzliche verifizierte Aufnahme, wirkliche SFTP-/AES-Übertragung und unabhängiger Restore ohne Quellblöcke | Nur Fixture/CI/Startstatus, fehlende Recoverymittel, Hash-/PG-Abweichung |
| Monitoring | Tatsächlicher regulärer Timerlauf mit neuem Code; korrekter neuer Offsite-Zeitpunkt nach Erfolg; Alarmpfad intakt | Längerer Deferred-Zustand, stale/falscher Erfolg, stummgeschaltete Alarme |
| Alarmzustellung | Bestehende Empfänger-/SMTPkonfiguration unverändert; falls neuer Test nötig: markierter Test plus tatsächliche Postfachbestätigung | SMTP-Rückgabe als Empfang ausgegeben, Transportfehler übergangen |
| Fremdisolation | Private Vor-/Nachhermetadaten aller anderen Jobs/Container und Health | Durch Upgrade verursachte fremde Veränderung; externe Drift ungeklärt, nicht „reparieren“ |
| Zeitplanung | Nur eigene vorher aktive Schedules wiederhergestellt; absolute nächste Madrid-Termine in Manager/UI | Globale Pause, anderes Jobziel/-zeitplan oder ursprünglich gestoppten Job aktiviert |

Ein Testalarmstatus bleibt getrennt vom normalen Monitorstatus. Unveränderte
Schwellen: eigene Artefakte 16/20 GiB, freier Speicher 20/10 GiB plus
Archivgrößenreserve und 15/10 Prozent, freie Inodes 10/5 Prozent, Alter 26/28 h.
Keine automatische Notlöschung bei Kapazitätsdruck. Ein v2-Leerzustand darf bis
zum echten Erfolg einen berechtigten Altersalarm erzeugen. Ein Vergleich dokumentiert
externe Drift ehrlich, ohne deshalb andere Dienste anzufassen.

## 8. Rollback ohne Verlust oder verwundbare Rotation

Der Standardfehlerzustand ist: eigene neue Capture-/Transferstarts ausgesetzt,
Guard wirksam, sämtliche Archive/Belege und neue Verbrauchsdaten erhalten,
Speicher-/Altersmonitor und Alarme weiter aktiv. Keine DB-/App-/Proxy-Rücknahme.

| Zustand | Sicheres Vorgehen |
| --- | --- |
| Noch keine Host-Mutation | Bestehende gesperrte Installation erhalten. Falls nur eigene Schedules pausiert wurden, ursprünglichen Zustand erst nach sicherem Idle-Abgleich zurücksetzen; sonst Betreiberentscheidung. |
| Teilweiser Dateitausch, noch keine neue Aktivität/Recovery | Eigene Starts weiter sperren; vollständiges gesichertes altes Betriebsdateiset koordiniert zurück, immer alte **gesperrte** Wartungsdatei `9c87b6…`. Hash/Rechte prüfen, daemon-reload, beide Units verifizieren. Kein Restore historischer Daten nötig, weil sie unberührt blieben. |
| Recovery der neuen Version offen | Neue passende Producer-/Cleanup-Version installiert lassen. Invocation/Konfigurationsfingerprint und exakte IDs/Labels prüfen; Recovery nur mit zugehörigem geschütztem Zustand und neuem --resume-only. Kein manueller Blanket-Start. Misslingt sie: Zustand erhalten, eskalieren, nicht Altcode darüberkopieren. |
| Neue/ungeklärte Duplicati-Session oder laufender Hook | Keine Skripte tauschen, keine Active-/Sessiondaten löschen, kein Restart. Alle Leser/Hooks natürlich enden lassen; gesonderte protokollierte Offline-Reconciliation. Kein Erfolg für abgebrochene Vorgänge. |
| Neuer v2-Erfolg/Consumption existiert | v2-Ledger und Sessionmanifeste dauerhaft behalten; weder leeren noch durch ältere Ledger ersetzen. Bei Betriebsdatei-Rollback alte Producer und Job weiterhin gesperrt lassen: Altcode würde neue Reservierungen ignorieren. Menschliche Wiederaufnahmeentscheidung notwendig. |
| Restore-/Fremd-/Monitoring-Abnahme scheitert | Keine Zeitplan-Reaktivierung. Bei ruhendem Workflow sicheren vollständigen Satz belassen oder zurücknehmen; alle neuen und alten Belege behalten, Alarme nicht abschalten. |

Original-`offsite-receipts.json` und historischer Proof werden bei keinem dieser
Schritte ersetzt, zurückkopiert oder umbenannt. Keine vorhandenen Archive
nach ready verschieben; kein Restore über Live-DB, `down -v`, Prune,
Container-Recreate oder Shared-Duplicati-Neustart. Gesicherter ungeschützter
Altcode ist **kein** Rückfallziel. Das gesperrte alte Set hat noch den bekannten
SIGTERM-/90-s-Cleanupmangel und bleibt deshalb ein Zustand mit pausierten eigenen
Starts, bis separat geklärt ist, wie sicher weiterbetrieben werden kann.

Ein Rollback nach neuem Capture darf weder das zusätzliche echte Backup löschen
noch neue Latest-/Session-/Recoveryevidenz auf Vorherstand zurückspulen. Die alte
Monitor-Leseseite sieht nach Binärrollback wieder den alten Offsite-Zeitpunkt;
steigende Altersalarme sind dann erwartet und dürfen nicht künstlich „geheilt“
werden. Wenn ein sicherer konsistenter Rollback nicht nachweisbar ist, sicheren
neuen gesperrten Satz belassen und Betreiberentscheidung anfordern.

## 9. Tatsächlich ausgeführte Prüfung, Risiken und Review-Stopp

Die Phase-1-Nachweise aus f5563d3 umfassen 45 lokale Operator-/P1-Tests und den
Node-Policytest, installierte Unit-Syntaxprüfung, zwei rein lesende Inventuren,
UI-Lesezustand und SFTP-Rechte/Kapazität. Der damalige reine Guard hatte fünf
zusätzliche lokale Fixturetests. Diese historischen Ergebnisse werden nicht als
neuer Nachweis dieses geänderten Aufsatzes ausgegeben.

Für diese Veröffentlichung wurde der komplette neue Diff lokal rekonstruiert,
kompiliert und mit neun synthetischen Tests geprüft: Legacy-Ledger wird nicht
verwendet, wiederholter No-op, Active-Exklusivität, neue Quittung nur in v2,
Einmalverbrauch/Replay, falsche Session, Bootstrap-Methodenschutz für alte Belege,
Lock-/Latest-Prüfung und exakter AST-Umfang (ein Rücksprung plus vier Stringwechsel).
Keine echte Aufnahme, Mail, DB oder SFTP-Verbindung; kein staging-Zugriff in diesem
Veröffentlichungsauftrag. Lokale Fixtures sind kein Live-Restore. Die spätere
Linux-/Duplicati-/systemd-Abnahme dieses Aufsatzes ist noch offen.

Offen bleiben: unabhängiger ChatGPT-Review, implementierter/geprüfter Installer
für den gesamten Satz einschließlich Acceptance-Unit, tatsächliche Linux-Prüfung
des zusätzlichen Aufsatzes, explizites zukünftiges Fenster und administrativer
Änderungsstopp, erneuter Live-Idle-/Platz-/Secret-Custody-Preflight, echter neuer
Restore und gegebenenfalls neue Alarm-Empfangsbestätigung. Bis zum Upgrade bleibt
der alte Wiederanlaufmangel bestehen; die Rotation ist lediglich gesperrt.
Speicher-/Transferumfang wachsen unter der Sperre. Root/operator und Docker-/
Hostverfügbarkeit bleiben Vertrauens-/Betriebsgrenzen, keine Garantie gegen
privilegierte Eingriffe oder Hardwareausfall.

**Jetzt STOPP:** Nur den Draft-PR unabhängig prüfen. Keine Hoständerung, keine
Installation, kein Reload/Restart, keine Jobänderung, keine Backup-/Belegänderung,
keine Rotation und kein Deployment durch Veröffentlichung oder Merge dieses
Plan-PRs. Weder #35 noch die übrigen Deployment-Abnahmen dadurch schließen.
Erst nach Review gesonderte ausdrückliche Phase-2-Freigabe; spätere Rotation
braucht erneut eine eigenständige Entscheidung.

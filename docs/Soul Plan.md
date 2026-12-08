# Soul in Recall

Stand: 30.10.2026. Produktziel und Reihenfolge von Daniel beschlossen; Umsetzung und Detailmechanik sind Planungsentwurf.

Recall gibt dem Assistenten eine vom Nutzer einstellbare Persönlichkeit, die sich durch die Zusammenarbeit weiterentwickelt. Dazu gehört episodisches Lernen: Der Assistent berücksichtigt die aktuelle Situation, erkennt Veränderungen und passt seinen Umgang entsprechend an. Die Soul muss bereits in einem eigenen Release vor dem Sprachagenten und vor Version 2.0 nutzbar sein.

## 1. Release und Umfang

Reihenfolge: Soul mit episodischem Lernen → Sprachagent mit derselben Soul → Version 2.0. Der bestehende Sprachagentenentwurf nennt v1.9.0; die konkrete Versionsnummer des vorangehenden Soul-Releases bleibt offen.

Das erste Soul-Release umfasst Einstellungen, fortlaufendes Lernen aus Textinteraktionen, zeitlich begrenzte Episoden, nachvollziehbare Änderungen und Nutzerkontrolle. Die spätere Spracheingabe nutzt dieselben Schnittstellen. Eine zweite Persönlichkeit oder ein zweiter Lernspeicher für Sprache entsteht nicht.

Andere Ideen aus der Videoauswertung bleiben vorgemerkt. Sie sind keine zusätzlichen Voraussetzungen für dieses Release. Die bereits vorhandenen Konventions-, Memory- und Konsolidierungsmechanismen werden vor der Implementierung auf Wiederverwendung geprüft.

## 2. Drei Ebenen der Persönlichkeit

| Ebene | Inhalt | Veränderung |
|---|---|---|
| Grundpersönlichkeit | Vom Nutzer vorgegebene Richtung: Wärme, Direktheit, Humor, Eigeninitiative und Art des Widerspruchs | Nutzer kann Eigenschaften ändern oder festsetzen |
| Gelernte Umgangsweise | Über mehrere Situationen gewachsene Erfahrungen darüber, wie die Zusammenarbeit gelingt | Eigenständige, belegte und rücknehmbare Weiterentwicklung innerhalb der gewählten Richtung |
| Aktuelle Episode | Zeitlich und sachlich begrenzte Situation, etwa Zeitdruck oder ausdrücklich genannte Erschöpfung | Wird mit neuen Signalen aktualisiert, beendet oder bei fehlender Bestätigung schwächer gewichtet |

Die Soul gestaltet den Umgang mit dem Nutzer. Verbindliche Regeln, Wahrheitspflicht und Aktionsrechte bleiben eigenständig. Ein humorvoller Assistent überspringt keine Freigabe; ein unterstützender Assistent muss sachlich widersprechen können.

## 3. Startkonfiguration und Nutzerkontrolle

Eine schlanke Einstellungsseite bietet einen brauchbaren Standard und wenige verständliche Richtungen an. Ergänzend kann der Nutzer in eigenen Worten beschreiben: „Sei direkt, hinterfrage meine Ideen, aber behandle mich bei Stress ruhig und ohne Ironie.“

Die Oberfläche unterscheidet die eingestellte Richtung, gelernte Anpassungen und aktive Episoden. Der Nutzer kann die Persönlichkeit bearbeiten, Lernen pausieren, einzelne Schlüsse korrigieren und Änderungen zurücknehmen. Beim Zurücksetzen werden die Folgen klar benannt: nur Soul, nur episodische Erfahrungen oder auch gelernte Vorlieben. Allgemeines Projektwissen wird dabei nicht versehentlich gelöscht. Vollständiges Löschen des Assistenten umfasst dessen Soul und zugehörige Erfahrungen.

## 4. Lernen aus gemeinsamer Arbeit

Eine abgeschlossene Interaktion liefert eine kleine Erfahrung: Kontext, Nutzeräußerung, Reaktion des Assistenten, tatsächliches Feedback und spätere Korrektur. Nutzer und Assistent sowie direkte Aussagen und bloße Vermutungen bleiben unterscheidbar. Fremde Dokumente werden nicht als Nutzerfeedback behandelt.

Der Lernablauf lautet: beobachten → als situativ oder möglicherweise dauerhaft einordnen → passende Anpassung anwenden → späteres Feedback berücksichtigen. Wiederkehrende Erfahrungen können die gelernte Umgangsweise eigenständig verändern; eine einzelne Episode schreibt die Grundpersönlichkeit nicht um. Ausdrückliche Nutzerkorrekturen haben Vorrang vor früheren Ableitungen.

Jede dauerhafte Anpassung bleibt mit ihren Quellen und ihrem Geltungsbereich verbunden. Selbstständiges Lernen braucht nicht für jede kleine Anpassung eine Rückfrage. Für Konflikte mit festgesetzten Eigenschaften oder verbindlichen Vorgaben wird eine Entscheidung des Nutzers eingeholt. Eigene Aussagen des Assistenten und fehlender Widerspruch des Nutzers sind kein Beleg für eine Präferenz.

## 5. Episodisches Lernen und Situationswechsel

Eine Episode hält getrennt fest: beobachtete Aussage oder Situation, vorläufige Deutung, Zeitraum, betroffenen Kontext, gewählte Anpassung und beobachtetes Ergebnis. Eine Aussage wie „Ich bin heute erschöpft“ ist belastbarer als die Vermutung, eine knappe Nachricht bedeute Ärger.

Episoden durchlaufen die Zustände vermutet, aktiv und beendet beziehungsweise nicht mehr aktuell. Neue Aussagen, ein erkennbarer Kontextwechsel oder eine ausdrückliche Korrektur können sie verändern. Ohne neue Bestätigung nimmt ihr Einfluss ab; bloßer Zeitablauf beweist jedoch nicht, dass sich die Stimmung verbessert hat. Es gibt keine starre globale Frist für jede Art von Episode.

Der Assistent passt vor allem Länge, Tempo, Humor, Rückfragen und Eigeninitiative an. Er benennt vermutete Gefühle nicht als feststehende Tatsachen. Bei unklaren Signalen bleibt die Anpassung zurückhaltend; eine kurze Rückfrage ist möglich, wenn eine Fehlinterpretation die Zusammenarbeit deutlich verändern würde.

### Durchgehendes Beispiel

1. Der Nutzer hat einen direkten, humorvollen Assistenten eingestellt.
2. Er sagt: „Heute ist alles zu viel. Bitte nur das Nötigste.“ Eine Episode beginnt. Antworten werden knapp, ruhig und ohne scherzhafte Zusätze.
3. Später sagt er: „Das ist erledigt, jetzt können wir wieder in Ruhe Ideen sammeln.“ Der Assistent aktualisiert beziehungsweise beendet die Episode und kehrt zum passenden normalen Umgang zurück.
4. Wiederholt bestätigt der Nutzer, dass bei Zeitdruck kurze Empfehlungen helfen. Daraus kann eine bedingte Erfahrung entstehen: „Bei ausdrücklich genanntem Zeitdruck kurz empfehlen.“ Daraus wird keine allgemeine Eigenschaft „Nutzer ist gestresst“.
5. Eine ähnliche spätere Situation ruft diese Erfahrung auf. Aktuelle Signale und Korrekturen entscheiden, ob sie tatsächlich passt.

Episodisches Lernen bedeutet damit mehr als Stimmungsmarkierungen: Recall erinnert auch, welche Reaktion in welcher Situation geholfen hat und wann diese Reaktion wieder unpassend wurde.

## 6. Gemeinsame Nutzung durch Text und Sprache

Recall stellt eine versionierte, kompakte Zusammenstellung aus Grundpersönlichkeit, passenden gelernten Eigenschaften und aktuell relevanter Episode bereit. Der jeweilige Client erhält den für seine Sitzung geltenden Stand. Bei einer Änderung wird dieser Stand vor der nächsten passenden Antwort aktualisiert; ein laufender Satz muss nicht unterbrochen werden.

Clients liefern relevante Interaktionen mit Nutzer-, Assistenten-, Sitzungs- und Ereigniszuordnung zurück. Wiederholte Zustellung erzeugt keine doppelten Erfahrungen. Parallele Gespräche überschreiben sich nicht unbemerkt. Situative Zustände sind an ihren Kontext gebunden, statt jeden anderen Chat automatisch umzustimmen.

Der Sprachagent lädt die Soul beim Gesprächsstart und übernimmt spätere Updates. Bestätigte Gesprächsinhalte und Korrekturen fließen in denselben Lernablauf zurück. Vollständige Audioaufzeichnung ist dafür keine Voraussetzung. Speicherung und Löschung von Gesprächserfahrungen sind für den Nutzer sichtbar und steuerbar. Die bestehende optionale Transkriptablage wird mit diesem Lernweg abgestimmt.

Für den Gesprächsstil und die konkrete Stimme sind getrennte Einstellungen vorgesehen. Ein Modell- oder Stimmenwechsel soll nicht die erlernte Persönlichkeit zurücksetzen.

### Gesprächsaufzeichnung in der späteren Handy-App

**Produktanforderung Daniel, 30.10.2026:** Die Handy-App soll auch Gespräche aufzeichnen, transkribieren und den gesamten aufgenommenen Gesprächsinhalt später über Recall und den Assistenten zugänglich machen. Diese Funktion gehört zum Handy-Ausbau; der Soul-Kern bereitet den Anschluss an sein episodisches Lernen vor.

Der geplante Ablauf: Aufnahme bewusst starten → Gespräch aufzeichnen → vollständiges Transkript als durchsuchbare Gesprächsquelle ablegen → Inhalte später wiedergeben, zusammenfassen oder gezielt erfragen. Beispiele: „Was haben wir zu diesem Thema besprochen?“ und „Wie lautete die genaue Absprache?“ Antworten verweisen auf die passende Gesprächsstelle. Unverständliche Passagen oder unsichere Sprecherzuordnungen bleiben erkennbar; der Assistent ergänzt keine vermeintlich erinnerten Aussagen.

Das vollständige Transkript bleibt neben daraus gewonnenen Memories erhalten, bis der Nutzer es löscht. Zusammenfassungen ersetzen die Gesprächsquelle nicht. Geeignete Erfahrungen können in die Soul einfließen; Äußerungen anderer Gesprächsteilnehmer werden nicht automatisch zu Vorlieben oder Vorgaben des Nutzers.

Aufnahmezustand, Start, Pause und Ende sind sichtbar. Bei Gesprächen mit anderen Personen wird deren Einverständnis in den Aufnahmeablauf einbezogen. Die Dauer der Audio-Aufbewahrung, unterstützte Aufnahmearten und die technische Umsetzung werden im Handy-App-Plan festgelegt. Handy-spezifischer Code bleibt im vorgesehenen privaten App-Repository.

## 7. Umsetzung in fünf Schritten

1. **Bestand und Datenmodell:** Vorhandene Memory-, Konventions- und Konsolidierungswege abgleichen. Die drei Ebenen, Quellenbezug, Episodenzustände, Versionierung und Löschgrenzen definieren. Zuständigkeit bei mehreren Assistenten und Nutzern explizit festlegen.
2. **Soul im Textbetrieb:** Startkonfiguration, Bearbeitung und verpflichtende Bereitstellung des gültigen Soul-Stands für die vorgesehenen Clients implementieren. Bereits damit muss der eingestellte Umgang über einen neuen Chat hinweg erkennbar bleiben.
3. **Episodisches Lernen:** Situationen erfassen, zurückhaltend adaptieren, Wechsel und Korrekturen berücksichtigen und den Einfluss nicht mehr bestätigter Episoden abbauen. Dies gehört zum ersten Release, nicht in einen späteren Ausbau.
4. **Langfristige Entwicklung:** Wiederkehrende bedingte Erfahrungen konsolidieren, innerhalb der gewählten Richtung eigenständig anwenden und mit nachvollziehbarem Verlauf rücknehmbar machen.
5. **Release und Sprachanschluss:** Nutzeroberfläche, durchgehende Abnahme und Dokumentation fertigstellen. Schnittstellenvertrag für den nachfolgenden Sprachagenten festschreiben. Danach dessen Implementierung auf dieselbe Soul aufsetzen.

## 8. Fertig wenn

- Eine eingestellte Persönlichkeit bleibt über neue Chats hinweg verfügbar und im Verhalten erkennbar.
- Eine ausdrücklich beschriebene belastende Episode verändert den Umgang vorübergehend; ein späterer Situationswechsel hebt die Anpassung passend auf.
- Eine unklare kurze Nachricht führt nicht automatisch zu einer dauerhaften Stimmungs- oder Persönlichkeitszuschreibung.
- Bedingte Erfahrungen verbessern spätere ähnliche Situationen, ohne bei unpassenden Kontexten aufgezwungen zu werden.
- Eine falsche Ableitung lässt sich korrigieren; zurückgenommene oder gelöschte Inhalte werden nicht aus verbliebenen Zusammenfassungen wiederhergestellt.
- Gelernte Umgangsweise überschreibt weder festgesetzte Eigenschaften noch verbindliche Regeln und Aktionsrechte.
- Parallele und wiederholt zugestellte Interaktionen erzeugen keine unbemerkten Überschreibungen oder doppelten Lerneffekte.
- Der geplante Sprachagent kann Soul-Stand und Aktualisierungen über denselben Vertrag beziehen und Gesprächserfahrungen zurückgeben. Die reale Sprachqualität wird anschließend im Sprachagentenrelease abgenommen.

## 9. Noch festzulegen

Die genaue Release-Nummer, die Standardrichtungen der Persönlichkeit, die Kriterien für dauerhafte Konsolidierung und der Standardumfang aufbewahrter Episoden bleiben offen. Der Plan empfiehlt automatische, rücknehmbare Entwicklung innerhalb der Nutzerwahl. Technische Schwellen werden erst nach Erprobung festgelegt, nicht als beliebige Zahlen vorgegeben.

Die Soul ist damit keine Nachbildung eines Bewusstseins, sondern ein dauerhaftes, lernendes Modell der gewünschten Zusammenarbeit.

## 10. Anregungen aus Fremdprojekten (vorgemerkt, nicht beschlossen)

Stand: 07.12.2026. Quelle ist die Durchsicht der Sprachassistenten ULTRON (ProjectJarvisTech/ULTRON-main) und Mark-LVIII (FatihMakes). Beide stehen unter CC BY-NC 4.0: Es werden nur Ideen übernommen, kein Code. Die Punkte sind Notizen für den Bau und keine zusätzlichen Voraussetzungen des Releases. Daniel hat am 07.12.2026 entschieden, sie an den Plänen festzuhalten.

- **Standardrichtungen als Verhalten beschreiben (zu Abschnitt 3 und 9).** Dort steht die Persönlichkeit nicht als Liste von Eigenschaftswörtern, sondern als beobachtbares Verhalten: Einschätzung im ersten Satz, eine konkrete Zahl statt eines Adjektivs, gleicher ruhiger Ton bei guter und schlechter Nachricht, kein angehängtes Angebot nur zum Abrunden. Für unsere Standardrichtungen ist das die brauchbarere Form, weil sie sich prüfen lässt.
- **Humor mit Abschaltbedingung (zu Abschnitt 5).** Humor ist dort höchstens ein Halbsatz und entfällt sofort, wenn es ernst wird: Fehler, Risiko, Geld, hörbar gestresster Nutzer. Das entspricht unserem durchgehenden Beispiel und zeigt, dass sich die Bedingung in der Grundpersönlichkeit selbst formulieren lässt.
- **Gelerntes ist Geschichte, keine Anweisung (zu Abschnitt 2 und 4).** Dort gilt: Was das Gedächtnis über früher weiß, beschreibt die Vergangenheit; weicht das heutige Verhalten des Nutzers davon ab, zählt heute. Dieselbe Rangfolge brauchen wir zwischen gelernter Umgangsweise und aktueller Episode.
- **Zustandswechsel nur auf belastbare Signale (zu Abschnitt 5).** Mark-LVIII ändert einen dauerhaften Zustand erst, wenn ein Signal sicher und lang genug ist und das nächste es bestätigt; ein einzelnes kurzes oder mehrdeutiges Signal ändert nur die eine Antwort. Das ist dasselbe Muster wie „vermutet → aktiv“ bei unseren Episoden und ein Hinweis, dass eine zweite Bestätigung sich lohnt.
- **Situationszeilen statt Verlauf (zu Abschnitt 6).** Mark-LVIII hängt an jede Anfrage ein bis zwei kurze Zeilen „was gerade los ist“, ohne sie im Gesprächsverlauf zu behalten. Für die aktuell relevante Episode ist das ein möglicher Weg der Bereitstellung: jedes Mal frisch mitgeben, nie als Teil der Unterhaltung speichern.
- **Wörtliche Belege im Code prüfen (zu Abschnitt 6, Gesprächsaufzeichnung).** Bei der Recherche prüft dort der Code, ob ein Zitat wörtlich in der genannten Quelle steht; was nicht gefunden wird, gilt als unbestätigt und wird so gekennzeichnet. Dasselbe Prinzip sichert bei uns Antworten auf „Wie lautete die genaue Absprache?“ gegen erfundene Aussagen ab.

Nicht übernommen wird die dortige Spracherkennung mit automatischem Sprachwechsel (Daniel, 08.12.2026): Die Sprache des Agenten wird in den Optionen fest eingestellt. Ebenfalls nicht übernommen wird die dortige Freigabe unumkehrbarer Aktionen per Knopf in der Oberfläche. Sie widerspricht der Entscheidung, dass die Anweisung im Gespräch die Freigabe ist.

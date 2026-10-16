// Editorial German explanations. Official source wording stays in the retained metadata.
const notes: Record<string, string> = {
  "WB:NY.GDP.MKTP.KD":
    "Gesamte Wirtschaftsleistung eines Jahres zu konstanten Preisen, in US-Dollar des Basisjahres 2015. Nicht kaufkraftbereinigt.",
  "WB:NY.GDP.MKTP.KD.ZG":
    "Veränderung des preisbereinigten BIP gegenüber dem Vorjahr. Eine jährliche Wachstumsrate, kein annualisiertes US-Quartalswachstum.",
  "WB:NY.GDP.PCAP.KD":
    "Preisbereinigte Wirtschaftsleistung je Einwohner, in konstanten US-Dollar von 2015. Keine Kaufkraftparitäten.",
  "WB:NE.CON.PRVT.KD":
    "Konsumausgaben privater Haushalte und privater Organisationen ohne Erwerbszweck, preisbereinigt in US-Dollar von 2015.",
  "WB:NE.GDI.FTOT.ZS":
    "Bruttoanlageinvestitionen, etwa in Gebäude, Maschinen und geistiges Eigentum, im Verhältnis zur Wirtschaftsleistung.",
  "WB:NE.EXP.GNFS.ZS":
    "Wert ausgeführter Waren und Dienstleistungen im Verhältnis zum BIP. Enthält keine reine Kapitalbewegung.",
  "WB:NE.IMP.GNFS.ZS":
    "Wert eingeführter Waren und Dienstleistungen im Verhältnis zum BIP.",
  "WB:NV.IND.MANF.ZS":
    "Anteil der Wertschöpfung des verarbeitenden Gewerbes an der gesamten Wirtschaftsleistung.",
  "WB:FP.CPI.TOTL.ZG":
    "Jährliche Veränderung des nationalen Verbraucherpreisindex. Definition und Warenkorb können vom harmonisierten HICP abweichen.",
  "WB:NY.GDP.DEFL.KD.ZG":
    "Jährliche Preisänderung der im BIP erfassten Produktion, gemessen am impliziten BIP-Deflator. Kein Verbraucherpreisindex.",
  "WB:SL.UEM.TOTL.ZS":
    "Arbeitslose als Anteil der Erwerbsbevölkerung ab 15 Jahren, als vergleichbare ILO-Modellschätzung. Keine monatliche nationale Meldung.",
  "WB:SL.UEM.1524.ZS":
    "Arbeitslose im Alter von 15 bis 24 Jahren als Anteil der Erwerbsbevölkerung derselben Altersgruppe; ILO-Modellschätzung.",
  "WB:SL.EMP.TOTL.SP.ZS":
    "Erwerbstätige ab 15 Jahren als Anteil der Bevölkerung ab 15 Jahren; ILO-Modellschätzung.",
  "WB:SL.TLF.CACT.ZS":
    "Erwerbstätige und Arbeitslose zusammen als Anteil der Bevölkerung ab 15 Jahren; ILO-Modellschätzung.",
  "WB:SL.TLF.TOTL.IN":
    "Zahl der Erwerbspersonen: Erwerbstätige und Arbeitslose, die dem Arbeitsmarkt zur Verfügung stehen.",
  "WB:SL.GDP.PCAP.EM.KD":
    "Wirtschaftsleistung je erwerbstätiger Person, kaufkraftbereinigt in konstanten internationalen Dollar von 2021. Keine Kennzahl je Arbeitsstunde.",
  "WB:SL.TLF.PART.ZS":
    "Anteil der Erwerbstätigen mit weniger als 35 tatsächlich geleisteten Wochenstunden nach der gemeinsamen Definition dieser ILO-Reihe.",
  "WB:SI.POV.GINI":
    "Ungleichheit der Einkommens- oder Konsumverteilung auf einer Skala von 0 bis 100. Null bedeutet Gleichverteilung; Erhebungen und Einkommensbegriffe unterscheiden sich.",
  "WB:SI.DST.10TH.10":
    "Anteil am gesamten Einkommen oder Konsum, der auf die reichsten zehn Prozent der Bevölkerung entfällt. Erhebungsdefinition beachten.",
  "WB:SI.DST.FRST.20":
    "Anteil am gesamten Einkommen oder Konsum, der auf die ärmsten zwanzig Prozent der Bevölkerung entfällt. Erhebungsdefinition beachten.",
  "WB:NY.ADJ.NNTY.PC.KD":
    "Nettonationaleinkommen je Einwohner nach Abzug von Abschreibungen und dem Abbau natürlicher Ressourcen, in konstanten US-Dollar von 2015.",
  "WB:NE.CON.PRVT.PC.KD":
    "Preisbereinigte private Konsumausgaben je Einwohner, in konstanten US-Dollar von 2015. Keine direkte Kaufkraft- oder Einkommensmessung.",
  "WB:GC.DOD.TOTL.GD.ZS":
    "Schulden der Zentralregierung im Verhältnis zum BIP. Andere staatliche Ebenen können fehlen; nicht mit der gesamtstaatlichen Maastricht-Schuldenquote gleichsetzen.",
  "WB:GC.XPN.TOTL.GD.ZS":
    "Aufwendungen der Zentralregierung im Verhältnis zum BIP. Die sektorale Abdeckung und Rechnungslegung unterscheiden sich von gesamtstaatlichen Eurostat-Ausgaben.",
  "WB:GC.REV.XGRT.GD.ZS":
    "Einnahmen der Zentralregierung ohne Zuschüsse im Verhältnis zum BIP. Nationale Abdeckung und Haushaltsjahr beachten.",
  "WB:GC.TAX.TOTL.GD.ZS":
    "Steuereinnahmen der Zentralregierung im Verhältnis zum BIP. Keine umfassende Abgabenquote aller staatlichen Ebenen.",
  "WB:GC.XPN.INTP.RV.ZS":
    "Zinszahlungen der Zentralregierung im Verhältnis zu ihren Einnahmen. Der Nenner ist nicht das BIP.",
  "WB:FS.AST.PRVT.GD.ZS":
    "Vom Finanzsektor an den Privatsektor bereitgestellte Finanzmittel im Verhältnis zum BIP; die enthaltenen Kreditinstrumente unterscheiden sich je Land.",
  "WB:FM.LBL.BMNY.GD.ZS":
    "Breite Geldmenge im Verhältnis zum BIP. Nationale Geldmengenbegriffe sind nicht automatisch identisch mit dem M3-Aggregat der EZB.",
  "WB:FR.INR.LEND":
    "Bankzinssatz für Kreditvergabe im Jahreswert. Kreditarten und typische Schuldner unterscheiden sich; einzelne Länder haben nur ältere Beobachtungen.",
  "WB:SP.POP.TOTL":
    "Geschätzte Wohnbevölkerung zur Jahresmitte. Nicht mit Eurostats Stichtagsbevölkerung am 1. Januar gleichsetzen.",
  "WB:SP.POP.GROW":
    "Jährliche Wachstumsrate der Bevölkerung auf Basis der Weltbank-Bevölkerungsreihe.",
  "WB:SP.DYN.TFRT.IN":
    "Hypothetische Kinderzahl je Frau, wenn die altersspezifischen Geburtenziffern eines Jahres über ihr Leben gelten würden. Keine abgeschlossene Kinderzahl eines Geburtsjahrgangs.",
  "WB:SP.DYN.CBRT.IN":
    "Lebendgeburten je 1.000 Personen der Bevölkerung eines Jahres. Keine Kinderzahl je Frau.",
  "WB:SP.DYN.CDRT.IN":
    "Todesfälle je 1.000 Personen der Bevölkerung eines Jahres. Altersstruktur beeinflusst den Vergleich.",
  "WB:SM.POP.NETM":
    "Zahl der Zugewanderten abzüglich der Abgewanderten im ausgewiesenen Zeitraum. Negative Werte bedeuten Nettoabwanderung.",
  "WB:SP.POP.65UP.TO.ZS":
    "Bevölkerung ab 65 Jahren als Anteil der Gesamtbevölkerung.",
  "WB:SP.URB.TOTL.IN.ZS":
    "Anteil der Bevölkerung in städtischen Gebieten. Die Einstufung als städtisch folgt nationalen Definitionen.",
  "WB:EN.POP.DNST":
    "Bevölkerung je Quadratkilometer Landfläche. Die verwendete Fläche schließt Binnengewässer aus.",
  "WB:SE.TER.ENRR":
    "Im Tertiärbereich eingeschriebene Personen unabhängig vom Alter, im Verhältnis zur entsprechenden Altersgruppe. Diese Bruttoquote kann über 100 Prozent liegen; kein Anteil mit Hochschulabschluss.",
  "WB:SE.XPD.TOTL.GD.ZS":
    "Öffentliche Bildungsausgaben im Verhältnis zum BIP; Erhebungsumfang und letzte verfügbare Jahre beachten.",
  "WB:SH.XPD.CHEX.GD.ZS":
    "Laufende Gesundheitsausgaben im Verhältnis zum BIP, ohne die gesondert erfassten Investitionsausgaben.",
  "WB:SH.XPD.CHEX.PC.CD":
    "Laufende Gesundheitsausgaben je Einwohner in US-Dollar zu laufenden Preisen. Weder preis- noch kaufkraftbereinigt.",
  "WB:SP.DYN.LE00.IN":
    "Erwartete Lebensjahre eines Neugeborenen bei den altersspezifischen Sterberaten des jeweiligen Jahres. Keine Vorhersage seiner tatsächlichen Lebensdauer.",
  "WB:SP.DYN.IMRT.IN":
    "Wahrscheinlichkeit, vor dem ersten Geburtstag zu sterben, ausgedrückt je 1.000 Lebendgeburten.",
  "WB:SH.MED.BEDS.ZS":
    "Verfügbare Krankenhausbetten je 1.000 Personen. Erfassungsumfang und Berichtsjahre unterscheiden sich.",
  "WB:SH.MED.PHYS.ZS":
    "Ärztinnen und Ärzte je 1.000 Personen. Personaldefinitionen und Erfassungsjahre unterscheiden sich.",
  "WB:EG.FEC.RNEW.ZS":
    "Erneuerbare Energie als Anteil am gesamten Endenergieverbrauch. Umfasst mehr als nur Strom; jüngste verfügbare Jahre können zurückliegen.",
  "WB:EG.USE.PCAP.KG.OE":
    "Primärenergieverbrauch je Einwohner, umgerechnet in Kilogramm Öläquivalent. Nicht mit Endenergie- oder Stromverbrauch gleichsetzen.",
  "WB:EG.USE.ELEC.KH.PC":
    "Stromverbrauch je Einwohner in Kilowattstunden nach der Energiebilanzdefinition der Quelle.",
  "WB:EG.IMP.CONS.ZS":
    "Nettoenergieimporte im Verhältnis zum Energieverbrauch. Negative Werte weisen auf einen Nettoexporteur hin.",
  "WB:EG.ELC.RNEW.ZS":
    "Stromerzeugung aus erneuerbaren Quellen als Anteil der gesamten Stromerzeugung. Kein Anteil am gesamten Energieverbrauch.",
  "WB:AG.LND.FRST.ZS":
    "Waldfläche als Anteil der Landfläche nach der Definition der Quelle; nicht jede baumbestandene Fläche zählt als Wald.",
  "WB:EN.GHG.ALL.PC.CE.AR5":
    "Treibhausgasemissionen je Einwohner, in CO₂-Äquivalenten nach AR5, ohne Landnutzung, Landnutzungsänderungen und Forstwirtschaft.",
  "ESTAT:hpi-level":
    "Preisindex gekaufter Wohnimmobilien einschließlich Neu- und Bestandsbauten. Jahresdurchschnitt, Basis 2015=100; keine jährliche Preisänderungsrate.",
  "ESTAT:housing-cost":
    "Anteil der Bevölkerung in Haushalten, deren Wohnkosten mehr als 40 Prozent des verfügbaren Einkommens ausmachen; Wohnbeihilfen werden nach Eurostat-Definition berücksichtigt.",
  "ESTAT:home-ownership":
    "Anteil der Bevölkerung, der in selbstgenutztem Wohneigentum lebt, mit oder ohne laufende Hypothek. Kein Anteil am Wohnungsbestand.",
  "ESTAT:government-debt":
    "Konsolidierte Bruttoschulden des gesamten Staates am Jahresende im Verhältnis zum BIP, nach Maastricht-Abgrenzung.",
  "ESTAT:government-balance":
    "Finanzierungsüberschuss oder Defizit des gesamten Staates im Verhältnis zum BIP. Positive Werte bedeuten Überschuss.",
  "ECB:eur-usd":
    "Monatlicher Durchschnitt des Euro-Referenzwechselkurses: US-Dollar für einen Euro.",
  "ECB:m3":
    "Geldmenge M3 in Millionen Euro, saison- und kalenderbereinigt. Der Euroraum hat eine wechselnde Zusammensetzung; keine konstante Ländergruppe.",
  HICP_TOTAL:
    "Harmonisierter Verbraucherpreisindex für den gesamten Warenkorb, Basis 2025=100. Zeigt das Preisniveau und ist keine Inflationsrate.",
  EU_ILO_UNEMPLOYMENT:
    "Monatliche saisonbereinigte Arbeitslosenquote nach EU-ILO-Abgrenzung für 15- bis 74-Jährige. Von der US-CPS-Definition ab 16 Jahren unterscheiden.",
  EU_ILO_UNEMPLOYMENT_NSA:
    "Monatliche unbereinigte Arbeitslosenquote nach EU-ILO-Abgrenzung für 15- bis 74-Jährige. Saisonale Muster bleiben enthalten.",
  US_CPS_UNEMPLOYMENT:
    "Monatliche saisonbereinigte US-Arbeitslosenquote U-3 für die zivile Erwerbsbevölkerung ab 16 Jahren, direkt vom BLS. Nicht identisch mit der EU-Definition.",
  POPULATION_JAN1:
    "Wohnbevölkerung am 1. Januar. Eine Stichtagszahl und kein Jahresdurchschnitt; nicht ohne ausdrückliche Methode als Jahresnenner verwenden.",
  TOTAL_FERTILITY_RATE:
    "Zusammengefasste Geburtenziffer: hypothetische Kinderzahl je Frau bei den altersspezifischen Raten eines Jahres. Quellstand und Schätzverfahren können von anderen Anbietern abweichen.",
};
const names: Record<string, string> = {
  HICP_TOTAL: "Harmonisierter Verbraucherpreisindex (HICP)",
  EU_ILO_UNEMPLOYMENT: "Arbeitslosenquote, EU-ILO, saisonbereinigt",
  EU_ILO_UNEMPLOYMENT_NSA: "Arbeitslosenquote, EU-ILO, unbereinigt",
  US_CPS_UNEMPLOYMENT: "Arbeitslosenquote USA, CPS U-3, saisonbereinigt",
  POPULATION_JAN1: "Bevölkerung am 1. Januar",
  TOTAL_FERTILITY_RATE: "Zusammengefasste Geburtenziffer, Eurostat",
};
export const indicatorName = (s: { code: string; name: string }) =>
  names[s.code] ?? s.name;
export const indicatorNote = (s: { code: string; definition: string }) =>
  notes[s.code] ?? s.definition;

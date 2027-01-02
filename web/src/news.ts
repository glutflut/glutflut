// What's new (shown once after a deploy that brings an entry the player hasn't
// seen, all missed ones: the newest open, older ones folded; settings →
// "Neuigkeiten" shows them all again). Newest first; `rules`:
// the game rules changed. New players start with all of it seen.
import { citySlug, lang } from "./i18n";
import { $ } from "./page";
import { KEYS, load, save } from "./store";
import { activeNotices, text as noticeText } from "./notices";
import { maintenanceLine } from "./maintenance";
import { paragraphs } from "./story";
import { withRegion } from "./region";

type Text = { title: string; items: string[] };
/** `regions`: only shown there (slugs); without it, everywhere. */
type Entry = { id: string; rules?: boolean; regions?: string[]; text: Record<string, Text> };

export const NEWS: Entry[] = [
  {
    id: "2027-01-02",
    rules: true,
    text: {
      de: { title: "Neu: Fairer für alle, die neu dabei sind", items: ["Rückenwind hält jetzt an deinen ersten drei Spieltagen in einer Kampagne: Deine Quellen halten länger und sind schwerer zu übernehmen.", "Wer mehr als zwei Glut oder Eis hat, bekommt für alle zusammen so viele Punkte wie für zwei. Weitere geben dir Reichweite, keine zusätzlichen Punkte.", "Die Obergrenze von 6000 Punkten am Tag gilt jetzt für alle Stufen.", "Zu jedem Fundstück, das du kennst, siehst du jetzt, ob sein Zeichen frei ist oder welche Seite es hat und seit wann. Tipp im Album auf den Namen."] },
      en: { title: "New: fairer for everyone who is new", items: ["The tailwind now lasts for your first three days of play in a campaign: your sources hold longer and are harder to take over.", "If you have more than two embers or ice sources, all of them together bring as many points as two. More of them give you reach, not extra points.", "The limit of 6000 points a day now applies to every level.", "For every find you know, you now see whether its emblem is free, or which side has it and since when. Tap its name in the album."] },
      fr: { title: "Nouveau : plus juste pour les nouveaux", items: ["Le coup de pouce dure maintenant pendant tes trois premiers jours de jeu dans une campagne : tes sources tiennent plus longtemps et sont plus difficiles à prendre.", "Si tu as plus de deux sources permanentes, elles rapportent ensemble autant de points que deux. Les autres te donnent de la portée, pas de points en plus.", "La limite de 6000 points par jour vaut maintenant pour tous les niveaux.", "Pour chaque trouvaille que tu connais, tu vois maintenant si son emblème est libre, ou quel camp l’a et depuis quand. Touche son nom dans l’album."] },
      es: { title: "Nuevo: más justo para quien empieza", items: ["La ventaja inicial dura ahora tus tres primeros días de juego en una campaña: tus fuentes aguantan más y cuesta más quitártelas.", "Si tienes más de dos fuentes permanentes, todas juntas dan tantos puntos como dos. Las demás te dan alcance, no puntos extra.", "El límite de 6000 puntos al día vale ahora para todos los niveles.", "En cada hallazgo que conoces ves ahora si su emblema está libre, o qué bando lo tiene y desde cuándo. Toca su nombre en el álbum."] },
      it: { title: "Novità: più equo per chi è nuovo", items: ["Il vantaggio iniziale dura ora per i tuoi primi tre giorni di gioco in una campagna: le tue sorgenti resistono di più e sono più difficili da conquistare.", "Se hai più di due sorgenti permanenti, tutte insieme portano tanti punti quanto due. Le altre ti danno portata, non punti in più.", "Il limite di 6000 punti al giorno vale ora per tutti i livelli.", "Per ogni ritrovamento che conosci ora vedi se il suo emblema è libero, oppure quale squadra ce l’ha e da quando. Tocca il nome nell’album."] },
      pl: { title: "Nowość: sprawiedliwiej dla nowych osób", items: ["Ułatwienie na start trwa teraz przez pierwsze trzy dni gry w kampanii: twoje źródła trzymają się dłużej i trudniej je przejąć.", "Jeśli masz więcej niż dwa stałe źródła, wszystkie razem dają tyle punktów co dwa. Kolejne dają zasięg, a nie dodatkowe punkty.", "Limit 6000 punktów dziennie obowiązuje teraz na każdym poziomie.", "Przy każdym znanym ci znalezisku widzisz teraz, czy jego godło jest wolne, albo która strona je ma i od kiedy. Stuknij nazwę w albumie."] },
      pt: { title: "Novo: mais justo para quem está começando", items: ["A vantagem inicial agora vale nos seus três primeiros dias de jogo em uma campanha: suas fontes duram mais e são mais difíceis de tomar.", "Se você tem mais de duas fontes permanentes, todas juntas rendem tantos pontos quanto duas. As outras dão alcance, não pontos a mais.", "O limite de 6000 pontos por dia agora vale para todos os níveis.", "Em cada achado que você conhece, agora dá para ver se o emblema está livre, ou qual time está com ele e desde quando. Toque no nome no álbum."] },
    },
  },
  {
    id: "2026-12-31",
    rules: true,
    text: {
      de: { title: "Neu: Mehr freies Land, und du wählst deine Seite", items: ["Natürliche Quellen sind schwächer geworden. Mehr Straßen bleiben grau, bis jemand sie erobert, und deine Eroberungen prägen mehr von der Karte.", "Haben die Lokale an einer natürlichen Quelle geschlossen, wird sie noch schwächer, wo wir die Öffnungszeiten kennen. Tipp auf die Kreuzung, dann siehst du, wann sie wieder öffnen.", "In flachen Städten zählen kleine Höhenunterschiede jetzt mehr: Feuer zieht bergauf, Wasser bergab.", "Wer neu dazukommt, wählt Feuer oder Wasser selbst, bis zur ersten Eroberung. Lädst du jemanden ein, ist deine Seite vorgeschlagen."] },
      en: { title: "New: more open ground, and you pick your side", items: ["Natural sources have become weaker. More streets stay grey until someone claims them, and your claims shape more of the map.", "When the places at a natural source are closed, it gets weaker still, where we know the opening hours. Tap the junction to see when they open again.", "In flat cities small differences in height now count for more: fire moves uphill, water downhill.", "New players choose fire or water themselves, until their first claim. If you invite someone, your side is suggested."] },
      fr: { title: "Nouveau : plus de terrain libre, et chacun choisit son camp", items: ["Les sources naturelles sont devenues plus faibles. Plus de rues restent grises jusqu’à ce que quelqu’un les conquière, et tes conquêtes marquent davantage la carte.", "Quand les établissements d’une source naturelle sont fermés, elle faiblit encore, là où nous connaissons les horaires. Touche le carrefour pour voir quand ils rouvrent.", "Dans les villes plates, les petites différences d’altitude comptent davantage : le feu monte, l’eau descend.", "Les nouveaux choisissent eux-mêmes le feu ou l’eau, jusqu’à leur première conquête. Si tu invites quelqu’un, ton camp lui est proposé."] },
      es: { title: "Nuevo: más terreno libre, y cada cual elige su bando", items: ["Las fuentes naturales son ahora más débiles. Más calles siguen grises hasta que alguien las conquista, y tus conquistas marcan más el mapa.", "Si los locales de una fuente natural están cerrados, se debilita aún más, donde conocemos los horarios. Toca el cruce para ver cuándo vuelven a abrir.", "En las ciudades llanas, las pequeñas diferencias de altura cuentan más: el fuego sube y el agua baja.", "Quien empieza elige fuego o agua, hasta su primera conquista. Si invitas a alguien, se le propone tu bando."] },
      it: { title: "Novità: più terreno libero, e ognuno sceglie la sua squadra", items: ["Le sorgenti naturali sono diventate più deboli. Più strade restano grigie finché qualcuno non le conquista, e le tue conquiste segnano di più la mappa.", "Se i locali di una sorgente naturale sono chiusi, si indebolisce ancora, dove conosciamo gli orari. Tocca l’incrocio per vedere quando riaprono.", "Nelle città pianeggianti i piccoli dislivelli contano di più: il fuoco sale, l’acqua scende.", "Chi inizia sceglie da sé fuoco o acqua, fino alla prima conquista. Se inviti qualcuno, gli viene proposta la tua squadra."] },
      pl: { title: "Nowość: więcej wolnego terenu i wybór strony", items: ["Naturalne źródła są teraz słabsze. Więcej ulic pozostaje szarych, dopóki ktoś ich nie zdobędzie, a twoje zdobycze bardziej kształtują mapę.", "Gdy lokale przy naturalnym źródle są zamknięte, słabnie ono jeszcze bardziej, tam gdzie znamy godziny otwarcia. Stuknij skrzyżowanie, aby zobaczyć, kiedy znów się otworzą.", "W płaskich miastach małe różnice wysokości liczą się teraz bardziej: ogień idzie pod górę, woda w dół.", "Nowe osoby same wybierają ogień albo wodę, aż do pierwszej zdobyczy. Gdy kogoś zaprosisz, zaproponujemy tej osobie twoją stronę."] },
      pt: { title: "Novo: mais terreno livre, e cada um escolhe seu time", items: ["As fontes naturais ficaram mais fracas. Mais ruas continuam cinzas até alguém conquistá-las, e suas conquistas marcam mais o mapa.", "Quando os locais de uma fonte natural estão fechados, ela enfraquece ainda mais, onde conhecemos os horários. Toque no cruzamento para ver quando reabrem.", "Em cidades planas, pequenas diferenças de altura agora contam mais: o fogo sobe, a água desce.", "Quem começa escolhe fogo ou água, até a primeira conquista. Se você convida alguém, seu time é sugerido."] },
    },
  },
  {
    id: "2026-12-21c",
    rules: true,
    text: {
      de: { title: "Neu: Nur noch echte Kreuzungen", items: ["Erobern kannst du jetzt dort, wo mindestens drei Straßen oder Wege zusammenkommen. Punkte mitten auf der Straße und die meisten Sackgassen fallen weg.", "Glut und Flut fließen dort weiter durch. Abgelegene Punkte ohne Kreuzung in der Nähe bleiben, und Quellen, die schon stehen, kannst du weiter erobern."] },
      en: { title: "New: only real junctions", items: ["You can now claim where at least three streets or paths meet. Points in the middle of a street and most dead ends are gone.", "Fire and water still flow through them. Remote points with no junction nearby stay, and you can still take sources that already stand."] },
      fr: { title: "Nouveau : seulement de vrais carrefours", items: ["Tu peux désormais conquérir là où au moins trois rues ou chemins se rejoignent. Les points au milieu d’une rue et la plupart des impasses disparaissent.", "Le feu et l’eau continuent d’y passer. Les points isolés sans carrefour à proximité restent, et tu peux toujours conquérir les sources déjà en place."] },
      es: { title: "Nuevo: solo cruces de verdad", items: ["Ahora puedes conquistar donde se juntan al menos tres calles o caminos. Desaparecen los puntos en medio de una calle y la mayoría de los callejones sin salida.", "El fuego y el agua siguen pasando por ellos. Los puntos apartados sin un cruce cerca se quedan, y puedes seguir conquistando las fuentes que ya existen."] },
      it: { title: "Novità: solo veri incroci", items: ["Ora puoi conquistare dove si incontrano almeno tre strade o sentieri. Spariscono i punti in mezzo a una strada e quasi tutti i vicoli ciechi.", "Il fuoco e l’acqua continuano a passarci. I punti isolati senza un incrocio vicino restano, e puoi ancora conquistare le sorgenti già presenti."] },
      pl: { title: "Nowość: tylko prawdziwe skrzyżowania", items: ["Teraz możesz zdobywać tam, gdzie spotykają się co najmniej trzy ulice lub ścieżki. Znikają punkty w środku ulicy i większość ślepych zaułków.", "Ogień i woda nadal przez nie płyną. Odległe punkty bez skrzyżowania w pobliżu zostają, a istniejące źródła nadal możesz zdobywać."] },
      pt: { title: "Novo: só cruzamentos de verdade", items: ["Agora você conquista onde pelo menos três ruas ou caminhos se encontram. Somem os pontos no meio da rua e a maioria das ruas sem saída.", "O fogo e a água continuam passando por eles. Pontos isolados sem cruzamento por perto ficam, e você ainda pode conquistar as fontes que já existem."] },
    },
  },
  {
    id: "2026-12-21b",
    rules: true,
    text: {
      de: { title: "Neu: Zeichen von Fundstücken", items: ["Hast du ein Fundstück aufgedeckt und legst in seiner Nähe eine dauerhafte Glut oder ein dauerhaftes Eis an, trägt deine Quelle sein Zeichen, ein goldenes Wappen auf der Karte. Jedes Zeichen gibt es nur einmal.", "Erobert die andere Seite deine Quelle und macht sie dauerhaft, geht das Zeichen mit. Du kannst es dir zurückholen."] },
      en: { title: "New: emblems of finds", items: ["If you have uncovered a find and place permanent embers or permanent ice near it, your source carries its emblem, a golden crest on the map. Each emblem exists only once.", "If the other side takes your source and makes it permanent, the emblem goes with it. You can win it back."] },
      fr: { title: "Nouveau : les emblèmes des trouvailles", items: ["Si tu as découvert une trouvaille et que tu places une braise ou une glace permanente à proximité, ta source porte son emblème, un blason doré sur la carte. Chaque emblème n’existe qu’une fois.", "Si l’autre camp prend ta source et la rend permanente, l’emblème part avec. Tu peux le reconquérir."] },
      es: { title: "Nuevo: emblemas de los hallazgos", items: ["Si has descubierto un hallazgo y colocas cerca una brasa o un hielo permanente, tu fuente lleva su emblema, un escudo dorado en el mapa. Cada emblema existe una sola vez.", "Si el otro bando toma tu fuente y la hace permanente, el emblema se va con ella. Puedes recuperarlo."] },
      it: { title: "Novità: gli emblemi dei ritrovamenti", items: ["Se hai scoperto un ritrovamento e lì vicino crei una brace o un ghiaccio permanente, la tua sorgente porta il suo emblema, uno stemma dorato sulla mappa. Ogni emblema esiste una volta sola.", "Se l’altra squadra prende la tua sorgente e la rende permanente, l’emblema va con lei. Puoi riconquistarlo."] },
      pl: { title: "Nowość: godła znalezisk", items: ["Jeśli masz odkryte znalezisko i w jego pobliżu założysz stały żar lub stały lód, twoje źródło nosi jego godło, złoty herb na mapie. Każde godło istnieje tylko raz.", "Gdy druga strona zdobędzie twoje źródło i uczyni je stałym, godło przechodzi razem z nim. Możesz je odzyskać."] },
      pt: { title: "Novo: emblemas dos achados", items: ["Se você já revelou um achado e coloca uma brasa ou um gelo permanente perto dele, sua fonte leva o emblema dele, um brasão dourado no mapa. Cada emblema existe só uma vez.", "Se o outro time toma sua fonte e a torna permanente, o emblema vai junto. Você pode reconquistá-lo."] },
    },
  },
  {
    id: "2026-12-21",
    text: {
      de: { title: "Neu: eigenes Aussehen und neue Gebiete", items: ["Gib deiner dauerhaften Glut oder deinem dauerhaften Eis ein eigenes Aussehen: Form, Farbe und Zeichen wählst du im Profil auf der Seite der Quelle. Mit höherer Stufe kommen mehr dazu. Alle sehen es auf der Karte, stärker wird die Quelle dadurch nicht.", "Dazu passt ein eigenes Bild: Wähle ein Foto, es sitzt dann im Rahmen deiner Farbe. Zuerst siehst nur du es. Ab 16 kannst du es einreichen; nach unserer Prüfung sehen es alle. Bitte keine Menschen, keine Namen und nichts von deinem Zuhause.", "Willkommen, 17 neue Gebiete! Rund um den Bodensee und in der Ostschweiz: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. Und an der Mosel: Trier.", "Winterthur und St. Gallen sind größer geworden."] },
      en: { title: "New: your own look, and new areas", items: ["Give your permanent embers or ice a look of its own: choose shape, colour and sign in your profile, on the source's page. Higher levels unlock more. Everyone sees it on the map; it doesn't make the source stronger.", "Add your own picture: choose a photo and it sits in a frame of your colour. At first only you see it. From 16 you can send it in; once we have checked it, everyone sees it. Please no people, no names and nothing of your home.", "Welcome, 17 new areas! Around Lake Constance and in eastern Switzerland: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. And on the Moselle: Trier.", "Winterthur and St. Gallen have grown."] },
      fr: { title: "Nouveau : ta propre apparence et de nouvelles zones", items: ["Donne à ta braise ou à ta glace permanente sa propre apparence : choisis la forme, la couleur et le signe dans ton profil, sur la page de la source. Les niveaux supérieurs en débloquent d’autres. Tout le monde la voit sur la carte ; la source n’en devient pas plus forte.", "Ajoute ta propre image : choisis une photo, elle s’affiche dans un cadre de ta couleur. Au début, personne d’autre ne la voit. Dès 16 ans, tu peux l’envoyer ; après notre vérification, tout le monde la voit. Pas de personnes, pas de noms et rien de chez toi, s’il te plaît.", "Bienvenue à 17 nouvelles zones ! Autour du lac de Constance et en Suisse orientale : Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. Et sur la Moselle : Trèves (Trier).", "Winterthour et Saint-Gall se sont agrandies."] },
      es: { title: "Nuevo: aspecto propio y nuevas zonas", items: ["Dale a tu brasa o hielo permanente un aspecto propio: elige forma, color y signo en tu perfil, en la página de la fuente. Con niveles más altos hay más. Todos lo ven en el mapa; la fuente no se hace más fuerte.", "Añade tu propia imagen: elige una foto y aparece en un marco de tu color. Al principio solo la ves tú. Desde los 16 años puedes enviarla; cuando la hayamos revisado, la ven todos. Por favor, sin personas, sin nombres y nada de tu casa.", "¡Bienvenidas, 17 zonas nuevas! Alrededor del lago de Constanza y en el este de Suiza: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. Y a orillas del Mosela: Tréveris (Trier).", "Winterthur y San Galo han crecido."] },
      it: { title: "Novità: un aspetto tutto tuo e nuove zone", items: ["Dai alla tua brace o al tuo ghiaccio permanente un aspetto tutto suo: scegli forma, colore e segno nel profilo, nella pagina della sorgente. Con i livelli più alti ce ne sono altri. Tutti lo vedono sulla mappa; la sorgente non diventa più forte.", "Aggiungi una tua immagine: scegli una foto e apparirà in una cornice del tuo colore. All’inizio la vedi solo tu. Dai 16 anni puoi inviarla; dopo il nostro controllo la vedono tutti. Per favore niente persone, niente nomi e nulla di casa tua.", "Benvenute, 17 nuove zone! Intorno al lago di Costanza e nella Svizzera orientale: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. E sulla Mosella: Treviri (Trier).", "Winterthur e San Gallo sono cresciute."] },
      pl: { title: "Nowość: własny wygląd i nowe obszary", items: ["Nadaj swojemu stałemu żarowi lub lodowi własny wygląd: kształt, kolor i znak wybierzesz w profilu, na stronie źródła. Wyższe poziomy odblokowują kolejne. Wszyscy widzą go na mapie; źródło nie staje się przez to silniejsze.", "Dodaj własny obrazek: wybierz zdjęcie, a pojawi się w ramce w twoim kolorze. Na początku widzisz je tylko ty. Od 16 lat możesz je wysłać; po sprawdzeniu zobaczą je wszyscy. Prosimy: bez ludzi, bez imion i nazwisk i bez twojego domu.", "Witamy 17 nowych obszarów! Wokół Jeziora Bodeńskiego i we wschodniej Szwajcarii: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. A nad Mozelą: Trewir (Trier).", "Winterthur i Sankt Gallen są teraz większe."] },
      pt: { title: "Novo: aparência própria e novas áreas", items: ["Dê à sua brasa ou ao seu gelo permanente uma aparência própria: escolha forma, cor e sinal no perfil, na página da fonte. Níveis mais altos liberam mais. Todos veem no mapa; a fonte não fica mais forte.", "Coloque também sua própria imagem: escolha uma foto e ela aparece numa moldura da sua cor. No começo só você a vê. A partir dos 16 anos você pode enviá-la; depois da nossa verificação, todos a veem. Por favor, sem pessoas, sem nomes e nada da sua casa.", "Bem-vindas, 17 novas áreas! Em volta do lago de Constança e no leste da Suíça: Frauenfeld, Weinfelden, Arbon, Wil, Schaffhausen, Rheintal, Appenzell, Toggenburg, Bülach, Uster, Rapperswil, Lindau, Bregenz, Zürcher Weinland, Zürcher Oberland, Wangen – March. E às margens do Mosela: Trier.", "Winterthur e St. Gallen cresceram."] },
    },
  },
  {
    id: "2026-12-04b",
    regions: ["region-konstanz"],
    text: {
      de: { title: "Konstanz: Glut & Flut ist Teil von KN.next", items: ["Die Stadt Konstanz erprobt Glut & Flut im Rahmen ihres Innovationswettbewerbs KN.next.", "Beim Spielen entstehen anonyme, zusammengefasste Zahlen dazu, wie die Innenstadt genutzt wird: wo sich Menschen aufhalten, wie lange, und wie sie Orte erleben. Die Stadt sieht nur Werte, hinter denen mindestens fünf Personen stehen, und nie Daten über dich.", "Du willst nicht mitgezählt werden? Schalte in den Einstellungen „In der Auswertung für die Stadt mitzählen“ aus und spiel einfach weiter."] },
      en: { title: "Konstanz: Glut & Flut is part of KN.next", items: ["The city of Konstanz is trialling Glut & Flut as part of its innovation competition KN.next.", "Playing produces anonymous, aggregated figures on how the city centre is used: where people spend time, for how long, and how they experience places. The city only sees values that stand for at least five people, and never data about you.", "Don't want to be counted? Switch off “Count me in the analysis for the city” in the settings and just keep playing."] },
      fr: { title: "Constance : Glut & Flut fait partie de KN.next", items: ["La ville de Constance teste Glut & Flut dans le cadre de son concours d’innovation KN.next.", "En jouant, on produit des chiffres anonymes et agrégés sur l’usage du centre-ville : où les gens s’arrêtent, combien de temps, et comment ils vivent les lieux. La ville ne voit que des valeurs qui concernent au moins cinq personnes, et jamais de données sur toi.", "Tu ne veux pas être compté·e ? Désactive « Me compter dans l’analyse pour la ville » dans les réglages et continue à jouer."] },
      es: { title: "Constanza: Glut & Flut forma parte de KN.next", items: ["La ciudad de Constanza prueba Glut & Flut en su concurso de innovación KN.next.", "Al jugar se generan cifras anónimas y agregadas sobre el uso del centro: dónde se detiene la gente, cuánto tiempo y cómo vive los lugares. La ciudad solo ve valores detrás de los que hay al menos cinco personas, y nunca datos sobre ti.", "¿No quieres que te cuenten? Desactiva «Contarme en el análisis para la ciudad» en los ajustes y sigue jugando."] },
      it: { title: "Costanza: Glut & Flut fa parte di KN.next", items: ["La città di Costanza sperimenta Glut & Flut nell’ambito del suo concorso per l’innovazione KN.next.", "Giocando nascono dati anonimi e aggregati su come viene usato il centro: dove le persone si fermano, per quanto tempo e come vivono i luoghi. La città vede solo valori dietro cui ci sono almeno cinque persone, e mai dati su di te.", "Non vuoi essere contato? Disattiva «Contami nell’analisi per la città» nelle impostazioni e continua a giocare."] },
      pl: { title: "Konstancja: Glut & Flut jest częścią KN.next", items: ["Miasto Konstancja testuje Glut & Flut w ramach swojego konkursu innowacji KN.next.", "Podczas gry powstają anonimowe, zbiorcze dane o tym, jak używane jest centrum: gdzie ludzie przebywają, jak długo i jak odbierają miejsca. Miasto widzi tylko wartości, za którymi stoi co najmniej pięć osób, i nigdy dane o tobie.", "Nie chcesz być liczony? Wyłącz w ustawieniach „Uwzględniaj mnie w analizie dla miasta” i graj dalej."] },
      pt: { title: "Constança: o Glut & Flut faz parte do KN.next", items: ["A cidade de Constança está testando o Glut & Flut no seu concurso de inovação KN.next.", "Ao jogar surgem números anônimos e agregados sobre o uso do centro: onde as pessoas ficam, por quanto tempo e como vivem os lugares. A cidade só vê valores por trás dos quais há pelo menos cinco pessoas, e nunca dados sobre você.", "Não quer ser contado? Desligue “Contar comigo na análise para a cidade” nas configurações e continue jogando."] },
    },
  },
  {
    id: "2026-12-04",
    text: {
      de: { title: "Neu: Standort-Hilfe", items: ["Klappt die Standortfreigabe nicht, oft auf dem iPhone? Unter Hilfe → „Standort freigeben“ steht Schritt für Schritt, was du einstellen musst, für iPhone und Android.", "Wichtig auf dem iPhone: „Genauer Standort“ einschalten, sonst weiß das Spiel nicht genau genug, wo du stehst."] },
      en: { title: "New: location help", items: ["Allowing your location not working, often on iPhone? Help → “Allow your location” shows step by step what to set, for iPhone and Android.", "Important on iPhone: turn on “Precise Location”, otherwise the game doesn't know precisely enough where you are."] },
      fr: { title: "Nouveau : aide pour la localisation", items: ["L’autorisation de localisation ne marche pas, souvent sur iPhone ? Aide → « Autoriser ta position » montre pas à pas quoi régler, pour iPhone et Android.", "Important sur iPhone : active « Position exacte », sinon le jeu ne sait pas assez précisément où tu es."] },
      es: { title: "Nuevo: ayuda de ubicación", items: ["¿No funciona el permiso de ubicación, a menudo en iPhone? Ayuda → «Permitir tu ubicación» explica paso a paso qué ajustar, para iPhone y Android.", "Importante en iPhone: activa «Ubicación exacta»; si no, el juego no sabe con suficiente precisión dónde estás."] },
      it: { title: "Novità: aiuto per la posizione", items: ["Il permesso di posizione non funziona, spesso su iPhone? Aiuto → «Consenti la posizione» spiega passo per passo cosa impostare, per iPhone e Android.", "Importante su iPhone: attiva «Posizione esatta», altrimenti il gioco non sa con abbastanza precisione dove sei."] },
      pl: { title: "Nowość: pomoc z lokalizacją", items: ["Nie udaje się włączyć lokalizacji, często na iPhonie? Pomoc → „Zezwól na lokalizację” pokazuje krok po kroku, co ustawić, na iPhonie i Androidzie.", "Ważne na iPhonie: włącz „Dokładna lokalizacja”, inaczej gra nie wie wystarczająco dokładnie, gdzie jesteś."] },
      pt: { title: "Novo: ajuda com a localização", items: ["A permissão de localização não funciona, muitas vezes no iPhone? Ajuda → “Permitir sua localização” mostra passo a passo o que ajustar, para iPhone e Android.", "Importante no iPhone: ative “Localização Exata”, senão o jogo não sabe com precisão suficiente onde você está."] },
    },
  },
  {
    id: "2026-11-25",
    rules: true,
    text: {
      de: { title: "Neu: Töne, Ringe und Träume", items: ["Jede Kreuzung hat jetzt ihren Ton: Nach dem Erobern klingt sie, je höher, desto heller. Derselbe Weg spielt immer dieselbe Melodie, ein ganz eigener Block klingt als Akkord. Abschalten in den Einstellungen („Töne der Straßen“).", "Ringe: Läufst du einmal rund um einen Block oder mehr, bis sich dein Weg schließt, hält der Ring 30 Minuten. Die andere Seite erobert darin nur mit halber Kraft.", "Die Stadt träumt: Zwischen Mitternacht und 5 Uhr siehst du sie, wie sie träumt. Was du dann eroberst, sät auch einen Traum, und am Morgen wird etwa jeder zweite wahr."] },
      en: { title: "New: notes, rings and dreams", items: ["Every junction now has its own note: it sounds after a claim, the higher up, the brighter. The same walk always plays the same tune, and a block that is all yours sounds as a chord. Switch it off in the settings (“Street notes”).", "Rings: walk once round a block or more until your path closes, and the ring holds for 30 minutes. The other side claims inside it at half strength.", "The city dreams: between midnight and 5 a.m. you see it as it dreams. What you claim then also plants a dream, and in the morning about every second one comes true."] },
      fr: { title: "Nouveau : notes, anneaux et rêves", items: ["Chaque carrefour a désormais sa note : elle sonne après une conquête, d’autant plus claire que l’endroit est haut. Le même chemin joue toujours la même mélodie, et un pâté de maisons entièrement à toi sonne comme un accord. À couper dans les réglages (« Notes des rues »).", "Anneaux : fais le tour d’un pâté de maisons ou plus jusqu’à ce que ton chemin se referme, et l’anneau tient 30 minutes. L’autre camp n’y conquiert qu’à moitié de sa force.", "La ville rêve : entre minuit et 5 h, tu la vois telle qu’elle rêve. Ce que tu conquiers alors sème aussi un rêve, et au matin environ un sur deux se réalise."] },
      es: { title: "Nuevo: notas, anillos y sueños", items: ["Cada cruce tiene ahora su nota: suena tras una conquista, más aguda cuanto más alto está. El mismo camino toca siempre la misma melodía, y una manzana toda tuya suena como un acorde. Se apaga en los ajustes («Notas de las calles»).", "Anillos: da una vuelta a una manzana o más hasta que tu camino se cierre, y el anillo resiste 30 minutos. El otro bando conquista dentro solo con media fuerza.", "La ciudad sueña: entre la medianoche y las 5 la ves como sueña. Lo que conquistes entonces también siembra un sueño, y por la mañana se cumple más o menos uno de cada dos."] },
      it: { title: "Novità: note, anelli e sogni", items: ["Ogni incrocio ha ora la sua nota: suona dopo una conquista, più acuta quanto più è in alto. Lo stesso percorso suona sempre la stessa melodia, e un isolato tutto tuo suona come un accordo. Si spegne nelle impostazioni («Note delle strade»).", "Anelli: fai il giro di un isolato o più finché il tuo percorso si chiude, e l’anello tiene per 30 minuti. L’altra squadra lì dentro conquista solo con metà forza.", "La città sogna: tra mezzanotte e le 5 la vedi come sogna. Ciò che conquisti allora semina anche un sogno, e al mattino circa uno su due si avvera."] },
      pl: { title: "Nowość: dźwięki, kręgi i sny", items: ["Każde skrzyżowanie ma teraz swój dźwięk: brzmi po zdobyciu, tym jaśniej, im wyżej leży. Ta sama droga zawsze gra tę samą melodię, a kwartał w całości twój brzmi jak akord. Wyłączysz to w ustawieniach („Dźwięki ulic”).", "Kręgi: obejdź kwartał lub więcej, aż twoja droga się zamknie, a krąg trzyma przez 30 minut. Druga strona zdobywa w nim tylko z połową siły.", "Miasto śni: między północą a 5 rano widzisz je takim, jakim śni. To, co wtedy zdobędziesz, zasiewa też sen, a rano spełnia się mniej więcej co drugi."] },
      pt: { title: "Novo: notas, anéis e sonhos", items: ["Cada cruzamento tem agora a sua nota: soa depois de uma conquista, mais aguda quanto mais alto. O mesmo caminho toca sempre a mesma melodia, e um quarteirão todo seu soa como um acorde. Desligue nas configurações («Notas das ruas»).", "Anéis: dê uma volta num quarteirão ou mais até o seu caminho se fechar, e o anel aguenta 30 minutos. O outro time conquista dentro dele só com metade da força.", "A cidade sonha: entre a meia-noite e as 5 você a vê como ela sonha. O que você conquistar então também planta um sonho, e de manhã mais ou menos um em cada dois se realiza."] },
    },
  },
  {
    id: "2026-11-08",
    rules: true,
    text: {
      de: { title: "Verbindungen brauchen jetzt Schlüssel", items: ["Jede neue Glut und jedes neue Eis bringt einen Schlüssel mit, manchmal zwei (mit höherer Stufe öfter). Frischst du eine Quelle auf, kommt höchstens einmal am Tag ein neuer dazu, bis zu zwei.", "Verbinden geht nur noch vor Ort: Stell dich an die eine Quelle und nimm einen Schlüssel der anderen. Der Schlüssel ist danach weg, Lösen kostet nichts.", "Eine Verbindung in eine andere Stadt braucht einen Schlüssel von beiden Quellen.", "Deine bisherigen Verbindungen in andere Städte gelten nicht mehr: Verbinde sie neu. Verbindungen innerhalb einer Stadt bleiben.", "Warum: Bisher ließ sich jede Verbindung jederzeit von überall umhängen. Jetzt zählt der Weg zur Quelle."] },
      en: { title: "Links now need keys", items: ["Every new source of embers or ice comes with a key, sometimes two (more often at higher levels). Refresh a source and you get a new one, at most once a day, up to two.", "Linking only works on site: stand at one source and use a key of the other. The key is gone afterwards; unlinking is free.", "A link into another city needs a key of both sources.", "Your existing links into other cities no longer work: link them again. Links within a city stay.", "Why: until now any link could be moved from anywhere at any time. Now the walk to the source counts."] },
      fr: { title: "Les liaisons demandent maintenant des clés", items: ["Chaque nouvelle braise et chaque nouvelle glace apporte une clé, parfois deux (plus souvent à un niveau élevé). Ravive une source et tu en reçois une nouvelle, au plus une par jour, jusqu’à deux.", "Relier ne se fait plus que sur place : tiens-toi à une source et utilise une clé de l’autre. La clé disparaît ensuite ; rompre une liaison est gratuit.", "Une liaison vers une autre ville demande une clé de chacune des deux sources.", "Tes liaisons actuelles vers d’autres villes ne fonctionnent plus : relie-les à nouveau. Les liaisons dans une même ville restent.", "Pourquoi : jusqu’ici, toute liaison pouvait être déplacée de n’importe où, à tout moment. Désormais, le chemin jusqu’à la source compte."] },
      es: { title: "Los enlaces ahora necesitan llaves", items: ["Cada brasa nueva y cada hielo nuevo trae una llave, a veces dos (más a menudo en niveles altos). Si renuevas una fuente recibes una nueva, como mucho una al día, hasta dos.", "Enlazar solo funciona en el lugar: ponte en una fuente y usa una llave de la otra. Después la llave desaparece; quitar un enlace es gratis.", "Un enlace a otra ciudad necesita una llave de cada una de las dos fuentes.", "Tus enlaces actuales a otras ciudades ya no valen: vuelve a enlazarlos. Los enlaces dentro de una ciudad se mantienen.", "Por qué: hasta ahora cualquier enlace se podía cambiar desde cualquier sitio y en cualquier momento. Ahora cuenta el camino hasta la fuente."] },
      it: { title: "I collegamenti ora richiedono chiavi", items: ["Ogni nuova brace e ogni nuovo ghiaccio porta una chiave, a volte due (più spesso ai livelli alti). Se rinfreschi una fonte ne ricevi una nuova, al massimo una al giorno, fino a due.", "Collegare funziona solo sul posto: mettiti presso una fonte e usa una chiave dell’altra. Dopo la chiave sparisce; scollegare è gratis.", "Un collegamento verso un’altra città richiede una chiave di entrambe le fonti.", "I tuoi collegamenti attuali verso altre città non valgono più: collegali di nuovo. I collegamenti all’interno di una città restano.", "Perché: finora ogni collegamento si poteva spostare da ovunque e in qualsiasi momento. Ora conta il cammino fino alla fonte."] },
      pl: { title: "Połączenia potrzebują teraz kluczy", items: ["Każdy nowy żar i każdy nowy lód przynosi klucz, czasem dwa (częściej na wyższych poziomach). Gdy odświeżysz źródło, dostajesz nowy, najwyżej jeden dziennie, do dwóch.", "Łączyć można już tylko na miejscu: stań przy jednym źródle i użyj klucza drugiego. Klucz potem znika; rozłączenie nic nie kosztuje.", "Połączenie z innym miastem wymaga klucza do obu źródeł.", "Twoje dotychczasowe połączenia z innymi miastami przestają działać: połącz je na nowo. Połączenia w obrębie miasta zostają.", "Dlaczego: dotąd każde połączenie dało się przepiąć w każdej chwili z dowolnego miejsca. Teraz liczy się droga do źródła."] },
      pt: { title: "Ligações agora precisam de chaves", items: ["Cada brasa nova e cada gelo novo traz uma chave, às vezes duas (mais vezes em níveis altos). Ao renovar uma fonte você ganha uma nova, no máximo uma por dia, até duas.", "Ligar só funciona no local: fique numa fonte e use uma chave da outra. Depois a chave some; desligar é grátis.", "Uma ligação para outra cidade precisa de uma chave de cada uma das duas fontes.", "Suas ligações atuais para outras cidades não valem mais: ligue-as de novo. Ligações dentro de uma cidade continuam.", "Por quê: até agora qualquer ligação podia ser mudada de qualquer lugar, a qualquer hora. Agora conta o caminho até a fonte."] },
    },
  },
  {
    id: "2026-11-01",
    rules: true,
    text: {
      de: { title: "Der Tag zählt nach Punkten", items: ["Der Balken „Heute“ und die gewonnenen Tage zählen jetzt die Punkte beider Seiten. Bisher zählte das gehaltene Gebiet, und dabei kam Wasser am See und am Fluss zu kurz.", "Die „Wie ist es hier?“-Karte fragt seltener."] },
      en: { title: "The day counts by points", items: ["The “Today” bar and the days won now count both sides’ points. Before, held ground counted, and water by the lake and the river lost out.", "The “How is it here?” card asks less often."] },
      fr: { title: "La journée se compte aux points", items: ["La barre « Aujourd’hui » et les journées gagnées comptent désormais les points des deux camps. Avant, c’était le terrain tenu, et l’eau près du lac et du fleuve était désavantagée.", "La carte « C’est comment ici ? » demande moins souvent."] },
      es: { title: "El día se cuenta por puntos", items: ["La barra «Hoy» y los días ganados cuentan ahora los puntos de ambos bandos. Antes contaba el terreno mantenido, y el agua junto al lago y al río salía perdiendo.", "La tarjeta «¿Cómo está aquí?» pregunta con menos frecuencia."] },
      it: { title: "La giornata si conta a punti", items: ["La barra «Oggi» e le giornate vinte ora contano i punti delle due squadre. Prima contava il territorio tenuto, e l’acqua vicino al lago e al fiume ne usciva svantaggiata.", "La scheda «Com’è qui?» chiede meno spesso."] },
      pl: { title: "Dzień liczy się w punktach", items: ["Pasek „Dziś” i wygrane dni liczą teraz punkty obu stron. Wcześniej liczył się utrzymany teren, a woda przy jeziorze i rzece była stratna.", "Karta „Jak tu jest?” pyta rzadziej."] },
      pt: { title: "O dia conta por pontos", items: ["A barra «Hoje» e os dias ganhos agora contam os pontos dos dois times. Antes contava o território mantido, e a água perto do lago e do rio saía perdendo.", "O cartão «Como está aqui?» pergunta menos vezes."] },
    },
  },
  {
    id: "2026-10-30b",
    rules: true,
    text: {
      de: {
        title: "Neu: Funkenflug und Flaschenpost",
        items: [
          "Funkenflug: Eroberst du als Feuer nahe einer Kuppe, fliegt manchmal ein Funke in eine Stadt in der Nähe. Er bringt dir einen Schlüssel zu einer Glut dort.",
          "Flaschenpost: Eroberst du als Wasser am Ufer eines großen Flusses, treibt manchmal eine Flasche flussabwärts in eine andere Stadt, etwa vom Neckar nach Mannheim oder den Rhein hinunter. Sie bringt dir einen Schlüssel zu einem Eis dort.",
          "Beides ist selten, höchstens einmal am Tag. Den Schlüssel findest du unter „Verbinden …“ an einer eigenen Quelle: Damit eroberst du dreimal in sieben Tagen rund um die Quelle drüben.",
          "Und bei jeder Eroberung drüben zeigt jetzt eine kleine Karte links die Stelle in der anderen Stadt, mit Glut und Eis rundherum. Tipp auf die Karte, um die Stadt zu öffnen.",
        ],
      },
      en: {
        title: "New: flying sparks and messages in a bottle",
        items: [
          "Flying sparks: when you claim near a hilltop as fire, a spark sometimes flies to a city nearby. It brings you a key to an ember there.",
          "Message in a bottle: when you claim on the bank of a big river as water, a bottle sometimes drifts downstream to another city, say from the Neckar to Mannheim or down the Rhine. It brings you a key to an ice source there.",
          "Both are rare, at most once a day. You find the key under “Link …” at one of your own sources: with it you claim around the source over there three times in seven days.",
          "And after every claim over there, a small map on the left now shows the place in the other city, with the embers and ice around it. Tap the map to open that city.",
        ],
      },
      fr: {
        title: "Nouveau&nbsp;: envol d’étincelles et bouteille à la mer",
        items: [
          "Envol d’étincelles&nbsp;: quand tu conquiers près d’un sommet côté feu, une étincelle s’envole parfois vers une ville proche. Elle t’apporte une clé d’une braise là-bas.",
          "Bouteille à la mer&nbsp;: quand tu conquiers au bord d’un grand fleuve côté eau, une bouteille descend parfois le courant jusqu’à une autre ville, par exemple du Neckar à Mannheim ou le long du Rhin. Elle t’apporte une clé d’une glace là-bas.",
          "C’est rare, au plus une fois par jour. Tu trouves la clé sous «&nbsp;Relier …&nbsp;» sur une de tes sources&nbsp;: avec elle, tu conquiers trois fois en sept jours autour de la source là-bas.",
          "Et après chaque conquête là-bas, une petite carte à gauche montre maintenant l’endroit dans l’autre ville, avec les braises et les glaces autour. Touche la carte pour ouvrir cette ville.",
        ],
      },
      es: {
        title: "Nuevo: chispas al viento y mensaje en una botella",
        items: [
          "Chispas al viento: si conquistas cerca de una colina como fuego, a veces una chispa vuela a una ciudad cercana. Te trae una llave a una brasa de allá.",
          "Mensaje en una botella: si conquistas en la orilla de un gran río como agua, a veces una botella baja con la corriente hasta otra ciudad, por ejemplo del Neckar a Mannheim o Rin abajo. Te trae una llave a un hielo de allá.",
          "Las dos cosas son raras, como mucho una vez al día. La llave aparece en «Enlazar …» en una fuente tuya: con ella conquistas tres veces en siete días alrededor de la fuente de allá.",
          "Y tras cada conquista allá, un mapa pequeño a la izquierda muestra ahora el sitio en la otra ciudad, con las brasas y los hielos alrededor. Toca el mapa para abrir esa ciudad.",
        ],
      },
      pl: {
        title: "Nowość: lot iskier i butelka z listem",
        items: [
          "Lot iskier: gdy jako ogień zdobywasz blisko wzgórza, iskra czasem leci do pobliskiego miasta. Przynosi ci klucz do tamtejszego żaru.",
          "Butelka z listem: gdy jako woda zdobywasz nad brzegiem dużej rzeki, butelka czasem płynie z prądem do innego miasta, np. Neckarem do Mannheim albo w dół Renu. Przynosi ci klucz do tamtejszego lodu.",
          "Jedno i drugie zdarza się rzadko, najwyżej raz dziennie. Klucz znajdziesz pod „Połącz …” przy własnym źródle: z nim zdobywasz trzy razy w ciągu siedmiu dni wokół tamtego źródła.",
          "Po każdym zdobyciu po tamtej stronie mała mapa po lewej pokazuje teraz to miejsce w drugim mieście, z żarem i lodem dookoła. Stuknij mapę, aby otworzyć to miasto.",
        ],
      },
      it: {
        title: "Novità: volo di scintille e messaggio in bottiglia",
        items: [
          "Volo di scintille: se conquisti vicino a un’altura come fuoco, a volte una scintilla vola in una città vicina. Ti porta una chiave per una Brace laggiù.",
          "Messaggio in bottiglia: se conquisti sulla riva di un grande fiume come acqua, a volte una bottiglia scende con la corrente fino a un’altra città, per esempio dal Neckar a Mannheim o giù per il Reno. Ti porta una chiave per un Ghiaccio laggiù.",
          "Succede di rado, al massimo una volta al giorno. Trovi la chiave sotto «Collega …» su una tua sorgente: con essa conquisti tre volte in sette giorni intorno alla sorgente laggiù.",
          "E dopo ogni conquista laggiù, una piccola mappa a sinistra mostra ora il punto nell’altra città, con le Braci e i Ghiacci intorno. Tocca la mappa per aprire quella città.",
        ],
      },
      pt: {
        title: "Novo: voo de faíscas e mensagem na garrafa",
        items: [
          "Voo de faíscas: quando você conquista perto de um morro como fogo, às vezes uma faísca voa para uma cidade próxima. Ela traz uma chave para uma Brasa de lá.",
          "Mensagem na garrafa: quando você conquista na margem de um grande rio como água, às vezes uma garrafa desce a correnteza até outra cidade, por exemplo do Neckar para Mannheim ou Reno abaixo. Ela traz uma chave para um Gelo de lá.",
          "As duas coisas são raras, no máximo uma vez por dia. A chave aparece em «Ligar …» numa fonte sua: com ela você conquista três vezes em sete dias ao redor da fonte de lá.",
          "E depois de cada conquista lá, um mapa pequeno à esquerda mostra agora o lugar na outra cidade, com as Brasas e os Gelos ao redor. Toque no mapa para abrir essa cidade.",
        ],
      },
    },
  },
  {
    id: "2026-10-30",
    rules: true,
    text: {
      de: {
        title: "Neu: Verbindungen in andere Städte, Schlüssel verschenken",
        items: [
          "Eine Glut- bzw. Eisquelle lässt sich jetzt auch mit einer eigenen Quelle in einer anderen Stadt verbinden („Verbinden …“ auf der Karte der Quelle). Stehst du an deiner Quelle hier, eroberst du mit „Drüben erobern“ rund um die dort. Die Kreuzung zählt für die Stadt drüben, die Punkte bekommst du hier.",
          "Schlüssel verschenken: Zu einer eigenen Quelle kannst du einen Schlüssel als Link oder QR-Code weitergeben, einen pro Woche. Wer ihn bekommt, kann damit von einer eigenen Quelle aus rund um deine erobern, und du bekommst ein Viertel der Punkte.",
          "„Drüben erobern“ geht jetzt verlässlicher: Das Spiel sucht selbst eine Kreuzung, die sich nehmen lässt, und sagt dir, wenn du zu weit von deiner Quelle weg stehst.",
        ],
      },
      en: {
        title: "New: links to other cities, give a key",
        items: [
          "An ember or ice source can now also be linked with one of your own sources in another city (“Link …” on the source’s card). Standing at your source here, you claim around the one there with “Claim over there”. The junction counts for the city over there; you get the points here.",
          "Give a key: for one of your own sources you can pass on a key as a link or QR code, one per week. Whoever gets it can claim around your source from one of their own, and you get a quarter of the points.",
          "“Claim over there” is more reliable now: the game picks a junction that can be taken, and tells you when you are too far from your source.",
        ],
      },
      fr: {
        title: "Nouveau&nbsp;: liens vers d’autres villes, offrir une clé",
        items: [
          "Une braise ou une glace peut maintenant aussi être reliée à une de tes sources dans une autre ville («&nbsp;Relier …&nbsp;» sur la carte de la source). Debout à ta source ici, tu conquiers autour de celle de là-bas avec «&nbsp;Conquérir là-bas&nbsp;». Le carrefour compte pour la ville là-bas&nbsp;; les points, tu les gagnes ici.",
          "Offrir une clé&nbsp;: pour une de tes sources, tu peux donner une clé sous forme de lien ou de code QR, une par semaine. Qui la reçoit peut conquérir autour de ta source depuis une des siennes, et tu reçois un quart des points.",
          "«&nbsp;Conquérir là-bas&nbsp;» marche mieux&nbsp;: le jeu choisit un carrefour qui peut être pris, et te dit quand tu es trop loin de ta source.",
        ],
      },
      es: {
        title: "Nuevo: enlaces a otras ciudades, regalar una llave",
        items: [
          "Una brasa o un hielo ahora también se puede enlazar con una fuente propia en otra ciudad («Enlazar …» en la tarjeta de la fuente). Parado en tu fuente de aquí, conquistas alrededor de la de allá con «Conquistar allá». El cruce cuenta para la ciudad de allá; los puntos los recibes aquí.",
          "Regalar una llave: para una fuente propia puedes dar una llave como enlace o código QR, una por semana. Quien la recibe puede conquistar alrededor de tu fuente desde una suya, y tú recibes una cuarta parte de los puntos.",
          "«Conquistar allá» funciona mejor: el juego elige un cruce que se pueda tomar y te avisa cuando estás demasiado lejos de tu fuente.",
        ],
      },
      pl: {
        title: "Nowość: połączenia z innymi miastami, podaruj klucz",
        items: [
          "Żar albo lód można teraz połączyć także z własnym źródłem w innym mieście („Połącz …” na karcie źródła). Stojąc przy swoim źródle tutaj, zdobywasz wokół tamtego przyciskiem „Zdobądź tam”. Skrzyżowanie liczy się dla tamtego miasta, punkty dostajesz tutaj.",
          "Podaruj klucz: do własnego źródła możesz przekazać klucz jako link albo kod QR, jeden na tydzień. Kto go dostanie, może zdobywać wokół twojego źródła ze swojego własnego, a ty dostajesz jedną czwartą punktów.",
          "„Zdobądź tam” działa pewniej: gra sama wybiera skrzyżowanie, które da się zająć, i mówi ci, gdy stoisz za daleko od swojego źródła.",
        ],
      },
      it: {
        title: "Novità: collegamenti con altre città, regala una chiave",
        items: [
          "Una Brace o un Ghiaccio ora si può collegare anche con una tua sorgente in un’altra città («Collega …» sulla scheda della sorgente). Stando alla tua sorgente qui, conquisti intorno a quella laggiù con «Conquista laggiù». L’incrocio conta per la città laggiù; i punti li ricevi qui.",
          "Regala una chiave: per una tua sorgente puoi passare una chiave come link o codice QR, una a settimana. Chi la riceve può conquistare intorno alla tua sorgente da una delle sue, e tu ricevi un quarto dei punti.",
          "«Conquista laggiù» è più affidabile: il gioco sceglie un incrocio che si può prendere e ti avvisa quando sei troppo lontano dalla tua sorgente.",
        ],
      },
      pt: {
        title: "Novo: ligações com outras cidades, dar uma chave",
        items: [
          "Uma Brasa ou um Gelo agora também pode ser ligado a uma fonte sua em outra cidade («Ligar …» no cartão da fonte). Parado na sua fonte aqui, você conquista ao redor da de lá com «Conquistar lá». O cruzamento conta para a cidade de lá; os pontos você recebe aqui.",
          "Dar uma chave: para uma fonte sua você pode passar uma chave como link ou código QR, uma por semana. Quem a recebe pode conquistar ao redor da sua fonte a partir de uma própria, e você recebe um quarto dos pontos.",
          "«Conquistar lá» ficou mais confiável: o jogo escolhe um cruzamento que dá para tomar e avisa quando você está longe demais da sua fonte.",
        ],
      },
    },
  },
  {
    id: "2026-10-29",
    text: {
      de: {
        title: "Neu: Einladen mit einem Tipp",
        items: [
          "Rechts bei den Kartenknöpfen gibt es jetzt den goldenen Knopf „Freunde einladen“. Er zeigt sofort deinen QR-Code: Halt ihn jemandem neben dir hin, oder teil deinen Link übers Handy.",
          "Wie bisher: Steigt jemand über deinen Link neu ein und spielt an einem späteren Tag wieder, bekommst du 200 Punkte.",
          "Tunnel: Nach einer Eroberung durch einen Tunnel fährt die Karte jetzt immer zu dir zurück.",
        ],
      },
      en: {
        title: "New: invite with one tap",
        items: [
          "The map buttons on the right now include a gold “Invite friends” button. It shows your QR code right away: hold it up to someone next to you, or share your link from your phone.",
          "As before: if someone joins through your link and plays again on a later day, you get 200 points.",
          "Tunnels: after a claim through a tunnel, the map now always comes back to you.",
        ],
      },
      fr: {
        title: "Nouveau&nbsp;: inviter en un geste",
        items: [
          "Parmi les boutons de la carte, à droite, il y a maintenant le bouton doré «&nbsp;Inviter des amis&nbsp;». Il affiche tout de suite ton code QR&nbsp;: montre-le à quelqu’un à côté de toi, ou partage ton lien depuis ton téléphone.",
          "Comme avant&nbsp;: si quelqu’un arrive par ton lien et rejoue un autre jour, tu gagnes 200 points.",
          "Tunnels&nbsp;: après une conquête par un tunnel, la carte revient maintenant toujours vers toi.",
        ],
      },
      es: {
        title: "Novedad: invitar con un toque",
        items: [
          "Entre los botones del mapa, a la derecha, está ahora el botón dorado «Invitar a amigos». Muestra tu código QR al instante: enséñaselo a quien esté a tu lado o comparte tu enlace desde el móvil.",
          "Como antes: si alguien entra con tu enlace y vuelve a jugar otro día, recibes 200 puntos.",
          "Túneles: después de una conquista por un túnel, el mapa ahora siempre vuelve a ti.",
        ],
      },
      pl: {
        title: "Nowość: zaproś jednym dotknięciem",
        items: [
          "Wśród przycisków mapy po prawej jest teraz złoty przycisk „Zaproś znajomych”. Od razu pokazuje twój kod QR: pokaż go komuś obok albo udostępnij link z telefonu.",
          "Jak dotąd: jeśli ktoś dołączy przez twój link i zagra ponownie innego dnia, dostajesz 200 pkt.",
          "Tunele: po zdobyciu przez tunel mapa zawsze wraca teraz do ciebie.",
        ],
      },
      it: {
        title: "Novità: invita con un tocco",
        items: [
          "Tra i pulsanti della mappa, a destra, c’è ora il pulsante dorato «Invita amici». Mostra subito il tuo codice QR: fallo vedere a chi ti sta accanto, oppure condividi il tuo link dal telefono.",
          "Come prima: se qualcuno entra con il tuo link e torna a giocare un altro giorno, ricevi 200 punti.",
          "Tunnel: dopo una conquista attraverso un tunnel, la mappa ora torna sempre da te.",
        ],
      },
      pt: {
        title: "Novidade: convide com um toque",
        items: [
          "Entre os botões do mapa, à direita, agora há o botão dourado “Convidar amigos”. Ele mostra seu QR code na hora: mostre para alguém ao seu lado ou compartilhe seu link pelo celular.",
          "Como antes: se alguém entrar pelo seu link e jogar de novo em outro dia, você ganha 200 pontos.",
          "Túneis: depois de uma conquista por um túnel, o mapa agora sempre volta para você.",
        ],
      },
    },
  },
  {
    id: "2026-10-28",
    text: {
      de: {
        title: "Neu: Freunde einladen",
        items: [
          "Im Profil gibt es jetzt „Freunde einladen“: Teil deinen Link übers Handy, kopier ihn oder zeig ihn als QR-Code, etwa jemandem, der neben dir steht.",
          "Steigt jemand über deinen Link neu ein, erobert mindestens fünf Kreuzungen und spielt an einem späteren Tag wieder, bekommst du 200 Punkte. Bis zu zehn Einladungen in 30 Tagen zählen.",
        ],
      },
      en: {
        title: "New: invite friends",
        items: [
          "Your profile now has “Invite friends”: share your link from your phone, copy it or show it as a QR code, for example to someone standing next to you.",
          "If someone joins through your link, claims at least five junctions and plays again on a later day, you get 200 points. Up to ten invites in 30 days count.",
        ],
      },
      fr: {
        title: "Nouveau&nbsp;: inviter des amis",
        items: [
          "Ton profil propose maintenant «&nbsp;Inviter des amis&nbsp;»&nbsp;: partage ton lien depuis ton téléphone, copie-le ou montre-le en code QR, par exemple à quelqu’un à côté de toi.",
          "Si quelqu’un arrive par ton lien, conquiert au moins cinq carrefours et rejoue un autre jour, tu gagnes 200 points. Jusqu’à dix invitations sur 30 jours comptent.",
        ],
      },
      es: {
        title: "Novedad: invita a tus amigos",
        items: [
          "En tu perfil está ahora «Invitar a amigos»: comparte tu enlace desde el móvil, cópialo o muéstralo como código QR, por ejemplo a quien esté a tu lado.",
          "Si alguien entra con tu enlace, conquista al menos cinco cruces y vuelve a jugar otro día, recibes 200 puntos. Cuentan hasta diez invitaciones en 30 días.",
        ],
      },
      pl: {
        title: "Nowość: zaproś znajomych",
        items: [
          "W profilu jest teraz „Zaproś znajomych”: udostępnij swój link z telefonu, skopiuj go albo pokaż jako kod QR, na przykład komuś, kto stoi obok.",
          "Jeśli ktoś dołączy przez twój link, zdobędzie co najmniej pięć skrzyżowań i zagra ponownie innego dnia, dostajesz 200 pkt. Liczy się do dziesięciu zaproszeń w ciągu 30 dni.",
        ],
      },
      it: {
        title: "Novità: invita gli amici",
        items: [
          "Nel profilo c’è ora «Invita amici»: condividi il tuo link dal telefono, copialo o mostralo come codice QR, per esempio a chi ti sta accanto.",
          "Se qualcuno entra con il tuo link, conquista almeno cinque incroci e torna a giocare un altro giorno, ricevi 200 punti. Contano fino a dieci inviti in 30 giorni.",
        ],
      },
      pt: {
        title: "Novidade: convide amigos",
        items: [
          "No seu perfil agora há “Convidar amigos”: compartilhe seu link pelo celular, copie ou mostre como QR code, por exemplo para quem está ao seu lado.",
          "Se alguém entrar pelo seu link, conquistar pelo menos cinco cruzamentos e jogar de novo em outro dia, você ganha 200 pontos. Contam até dez convites em 30 dias.",
        ],
      },
    },
  },
  {
    id: "2026-10-27",
    rules: true,
    text: {
      de: {
        title: "Neu: Bilder, verbundene Glut und Eis, sprudelnde Quellen",
        items: [
          "Erobern sieht jetzt anders aus: Feuer schießt die Straßen bergauf, Wasser fließt bergab, vom eroberten Ort aus. Die Eroberungen der anderen blitzen auch auf, und deine Glut trägt eine Flamme, dein Eis einen Kristall.",
          "Die Quelle sprudelt, die Glut erwacht: Bleib an einer Senke (Wasser) oder auf einer Kuppe (Feuer) eine Minute stehen. Dann steigt dort eine Quelle auf, und mit ihr die ganze Senke bzw. Kuppe, bis zu acht Kreuzungen.",
          "Glut und Eis verbinden: Zwei deiner Glutquellen bzw. Eisquellen kannst du verbinden („Verbinden …“ auf der Karte der Quelle). Stehst du an der einen, eroberst du mit „Drüben erobern“ rund um die andere, egal wie weit sie weg ist.",
          "Kapitel mit Geschichte: Kampagnen erzählen, was passiert, und manche Fundstücke sind Briefe. Was war, steht in der Chronik; im Album öffnet jedes Fundstück sein Bild wieder.",
        ],
      },
      en: {
        title: "New: visuals, linked embers and ice, rising springs",
        items: [
          "Claiming looks different now: fire races uphill along the streets, water flows downhill, from the place you claimed. Other players’ claims flash too, and your embers carry a flame, your ice a crystal.",
          "The spring rises, the embers wake: stay a minute at a hollow (water) or on a hilltop (fire). A source rises there, and with it the whole hollow or hilltop, up to eight junctions.",
          "Link embers and ice: you can link two of your embers or two of your ice (“Link …” on the source’s card). Standing at one, “Claim over there” claims around the other, however far away it is.",
          "Chapters with a story: campaigns tell what happens, and some finds are letters. What happened is in the chronicle; in the album every find opens its picture again.",
        ],
      },
      fr: {
        title: "Nouveau : images, braises et glace reliées, sources qui jaillissent",
        items: [
          "Conquérir a changé d’allure&nbsp;: le feu file vers le haut des rues, l’eau coule vers le bas, depuis le lieu conquis. Les conquêtes des autres scintillent aussi, et tes braises portent une flamme, ta glace un cristal.",
          "La source jaillit, les braises s’éveillent&nbsp;: reste une minute dans un creux (eau) ou sur une butte (feu). Une source y jaillit, et avec elle tout le creux ou toute la butte, jusqu’à huit carrefours.",
          "Relier braises et glace&nbsp;: tu peux relier deux de tes braises ou deux de tes glaces («&nbsp;Relier …&nbsp;» sur la fiche de la source). Devant l’une, «&nbsp;Conquérir là-bas&nbsp;» conquiert autour de l’autre, quelle que soit la distance.",
          "Des chapitres avec une histoire&nbsp;: les campagnes racontent ce qui se passe, et certaines trouvailles sont des lettres. Ce qui s’est passé est dans la chronique&nbsp;; dans l’album, chaque trouvaille rouvre son image.",
        ],
      },
      es: {
        title: "Novedades: imágenes, brasas y hielo enlazados, manantiales que brotan",
        items: [
          "Conquistar se ve distinto: el fuego sube corriendo por las calles, el agua baja, desde el lugar conquistado. Las conquistas de los demás también destellan, y tus brasas llevan una llama, tu hielo un cristal.",
          "Brota el manantial, despiertan las brasas: quédate un minuto en una hondonada (agua) o en una loma (fuego). Allí brota una fuente, y con ella toda la hondonada o la loma, hasta ocho cruces.",
          "Enlazar brasas y hielo: puedes enlazar dos de tus brasas o dos de tus hielos («Enlazar …» en la ficha de la fuente). Junto a una, «Conquistar allá» conquista alrededor de la otra, esté donde esté.",
          "Capítulos con historia: las campañas cuentan lo que pasa, y algunos hallazgos son cartas. Lo ocurrido está en la crónica; en el álbum cada hallazgo vuelve a abrir su imagen.",
        ],
      },
      pl: {
        title: "Nowości: obrazy, połączony żar i lód, tryskające źródła",
        items: [
          "Zdobywanie wygląda teraz inaczej: ogień pędzi ulicami pod górę, woda spływa w dół, od zdobytego miejsca. Zdobycze innych też błyskają, a twój żar nosi płomień, twój lód kryształ.",
          "Źródło tryska, żar się budzi: postój minutę w zagłębieniu (woda) albo na wzniesieniu (ogień). Wytryska tam źródło, a z nim całe zagłębienie albo wzniesienie, do ośmiu skrzyżowań.",
          "Połącz żar i lód: dwa swoje żary albo dwa lody możesz połączyć („Połącz …” na karcie źródła). Stojąc przy jednym, „Zdobądź tam” zdobywa wokół drugiego, bez względu na odległość.",
          "Rozdziały z historią: kampanie opowiadają, co się dzieje, a niektóre znaleziska to listy. To, co było, jest w kronice; w albumie każde znalezisko znów otwiera swój obraz.",
        ],
      },
      it: {
        title: "Novità: immagini, braci e ghiaccio collegati, sorgenti che sgorgano",
        items: [
          "Conquistare ha un altro aspetto: il fuoco corre in salita lungo le strade, l’acqua scorre in discesa, dal posto conquistato. Anche le conquiste degli altri brillano, e le tue braci portano una fiamma, il tuo ghiaccio un cristallo.",
          "La sorgente sgorga, le braci si svegliano: resta un minuto in un avvallamento (acqua) o su un dosso (fuoco). Lì sorge una fonte, e con essa tutto l’avvallamento o il dosso, fino a otto incroci.",
          "Collega braci e ghiaccio: puoi collegare due tue braci o due tuoi ghiacci («Collega …» sulla scheda della fonte). Vicino a una, «Conquista laggiù» conquista intorno all’altra, per quanto lontana sia.",
          "Capitoli con una storia: le campagne raccontano cosa succede, e alcuni ritrovamenti sono lettere. Quel che è stato è nella cronaca; nell’album ogni ritrovamento riapre la sua immagine.",
        ],
      },
      pt: {
        title: "Novidades: imagens, brasas e gelo ligados, nascentes que brotam",
        items: [
          "Conquistar está diferente: o fogo sobe a correr pelas ruas, a água desce, a partir do sítio conquistado. As conquistas dos outros também brilham, e as tuas brasas levam uma chama, o teu gelo um cristal.",
          "A nascente brota, as brasas despertam: fica um minuto numa depressão (água) ou numa colina (fogo). Brota lá uma fonte, e com ela toda a depressão ou colina, até oito cruzamentos.",
          "Ligar brasas e gelo: podes ligar duas das tuas brasas ou dois dos teus gelos («Ligar …» na ficha da fonte). Junto de uma, «Conquistar lá» conquista à volta da outra, esteja onde estiver.",
          "Capítulos com história: as campanhas contam o que acontece, e alguns achados são cartas. O que aconteceu está na crónica; no álbum cada achado volta a abrir a sua imagem.",
        ],
      },
    },
  },
  {
    id: "2026-10-11",
    rules: true,
    text: {
      de: {
        title: "Gezeiten in Hamburg",
        items: [
          "Gezeiten live: In Hamburg zählt jetzt der Wasserstand der Elbe (Pegel St. Pauli). Bei Flut haben es bis etwa 400&nbsp;m vom Wasser die natürlichen Feuerquellen schwerer, bei Ebbe die Wasserquellen. Das 🌊 neben dem Wetter zeigt den Stand.",
          "Bitte Abstand zum Wasser halten: Anleger, Uferkanten und Watt sind kein Spielfeld, und am Ufer selbst setzt das Spiel keine Ziele.",
        ],
      },
      en: {
        title: "Tides in Hamburg",
        items: [
          "Live tide: in Hamburg the level of the Elbe now counts (St. Pauli gauge). At high tide, up to about 400&nbsp;m from the water, natural fire sources have a harder time; at low tide the water sources do. The 🌊 next to the weather shows the state.",
          "Please keep away from the water: piers, quay edges and mudflats are no playing field, and the game sets no targets at the shore itself.",
        ],
      },
      fr: {
        title: "Marées à Hambourg",
        items: [
          "Marée en direct&nbsp;: à Hambourg, le niveau de l’Elbe compte maintenant (échelle de Sankt Pauli). À marée haute, jusqu’à environ 400&nbsp;m de l’eau, les sources de feu naturelles ont plus de mal&nbsp;; à marée basse, ce sont les sources d’eau. Le 🌊 à côté de la météo montre l’état.",
          "Garde tes distances avec l’eau&nbsp;: pontons, bords de quai et estran ne font pas partie du jeu, et le jeu ne place aucun objectif sur la rive même.",
        ],
      },
      es: {
        title: "Mareas en Hamburgo",
        items: [
          "Marea en directo: en Hamburgo ahora cuenta el nivel del Elba (mareógrafo de St. Pauli). Con marea alta, hasta unos 400&nbsp;m del agua, las fuentes de fuego naturales lo tienen más difícil; con marea baja, las de agua. El 🌊 junto al tiempo muestra el estado.",
          "Mantente lejos del agua: muelles, bordes del malecón y zonas de marea no son terreno de juego, y el juego no pone objetivos en la orilla misma.",
        ],
      },
      pl: {
        title: "Pływy w Hamburgu",
        items: [
          "Pływy na żywo: w Hamburgu liczy się teraz poziom Łaby (wodowskaz St. Pauli). Przy przypływie, do około 400&nbsp;m od wody, naturalne źródła ognia mają trudniej, przy odpływie źródła wody. 🌊 obok pogody pokazuje stan.",
          "Trzymaj się z dala od wody: pomosty, krawędzie nabrzeża i watty nie są polem gry, a na samym brzegu gra nie wyznacza celów.",
        ],
      },
      it: {
        title: "Maree ad Amburgo",
        items: [
          "Marea dal vivo: ad Amburgo ora conta il livello dell’Elba (mareografo di St. Pauli). Con l’alta marea, fino a circa 400&nbsp;m dall’acqua, le fonti di fuoco naturali fanno più fatica; con la bassa marea quelle d’acqua. Il 🌊 accanto al meteo mostra lo stato.",
          "Stai lontano dall’acqua: pontili, bordi delle banchine e zone di marea non fanno parte del gioco, e sulla riva stessa il gioco non mette obiettivi.",
        ],
      },
      pt: {
        title: "Marés em Hamburgo",
        items: [
          "Maré ao vivo: em Hamburgo agora conta o nível do Elba (marégrafo de St. Pauli). Na maré alta, até uns 400&nbsp;m da água, as fontes de fogo naturais têm mais dificuldade; na maré baixa, as de água. O 🌊 ao lado do tempo mostra o estado.",
          "Fique longe da água: píeres, bordas de cais e áreas de maré não são campo de jogo, e na própria margem o jogo não coloca alvos.",
        ],
      },
    },
  },
  {
    id: "2026-10-10c",
    text: {
      de: {
        title: "Globus und Portugiesisch",
        items: [
          "Unten in der Leiste führt „Globus“ zum Spielstand weltweit auf dem Globus von Weathermarble (externe Seite).",
          "Glut &amp; Flut gibt es jetzt auch auf Portugiesisch.",
        ],
      },
      en: {
        title: "Globe and Portuguese",
        items: [
          "“Globe” in the bottom line leads to the game worldwide on the Weathermarble globe (external site).",
          "Glut &amp; Flut is now also available in Portuguese.",
        ],
      },
      fr: {
        title: "Globe et portugais",
        items: [
          "«&nbsp;Globe&nbsp;» dans la barre du bas mène à la partie dans le monde entier sur le globe de Weathermarble (site externe).",
          "Glut &amp; Flut existe maintenant aussi en portugais.",
        ],
      },
      es: {
        title: "Globo y portugués",
        items: [
          "«Globo», en la barra inferior, lleva al juego en todo el mundo en el globo de Weathermarble (sitio externo).",
          "Glut &amp; Flut ya está también en portugués.",
        ],
      },
      pl: {
        title: "Globus i portugalski",
        items: [
          "„Globus” na dolnym pasku prowadzi do stanu gry na całym świecie na globusie Weathermarble (strona zewnętrzna).",
          "Glut &amp; Flut jest teraz dostępny także po portugalsku.",
        ],
      },
      it: {
        title: "Globo e portoghese",
        items: [
          "«Globo» nella barra in basso porta alla partita in tutto il mondo sul globo di Weathermarble (sito esterno).",
          "Glut &amp; Flut ora c’è anche in portoghese.",
        ],
      },
      pt: {
        title: "Globo e português",
        items: [
          "“Globo”, na barra de baixo, leva ao jogo no mundo inteiro no globo da Weathermarble (site externo).",
          "Glut &amp; Flut agora também está em português.",
        ],
      },
    },
  },
  {
    id: "2026-10-10b",
    rules: true,
    text: {
      de: {
        title: "Sonne live und Stadt-Serie",
        items: [
          "Sonne live: Klarer Himmel tagsüber hilft jetzt dem Feuer, genau dort, wo kaum Wolken sind (Wasser altert schneller, natürliche Wasserquellen sind schwächer). Das Gegenstück zum Regen.",
          "In der Rangliste steht jetzt, wie viele Tage in Folge in deiner Stadt mindestens fünf Leute Punkte geholt haben. Bringt Leute mit!",
        ],
      },
      en: {
        title: "Live sun and city streak",
        items: [
          "Live sun: a clear sky by day now helps fire, exactly where there are hardly any clouds (water ages faster, natural water sources are weaker). The counterpart to rain.",
          "The leaderboard now shows how many days in a row at least five people scored points in your city. Bring people along!",
        ],
      },
      fr: {
        title: "Soleil en direct et série de la ville",
        items: [
          "Soleil en direct&nbsp;: un ciel dégagé en journée aide maintenant le feu, exactement là où il y a peu de nuages (l’eau vieillit plus vite, les sources d’eau naturelles sont plus faibles). Le pendant de la pluie.",
          "Le classement montre maintenant combien de jours d’affilée au moins cinq personnes ont marqué des points dans ta ville. Amène du monde&nbsp;!",
        ],
      },
      es: {
        title: "Sol en directo y racha de la ciudad",
        items: [
          "Sol en directo: un cielo despejado de día ayuda ahora al fuego, justo donde apenas hay nubes (el agua envejece más rápido, las fuentes de agua naturales son más débiles). La contrapartida de la lluvia.",
          "La clasificación muestra ahora cuántos días seguidos al menos cinco personas han conseguido puntos en tu ciudad. ¡Trae gente!",
        ],
      },
      pl: {
        title: "Słońce na żywo i seria miasta",
        items: [
          "Słońce na żywo: czyste niebo za dnia pomaga teraz ogniowi, dokładnie tam, gdzie prawie nie ma chmur (woda starzeje się szybciej, naturalne źródła wody są słabsze). Odpowiednik deszczu.",
          "Ranking pokazuje teraz, ile dni z rzędu co najmniej pięć osób zdobyło punkty w twoim mieście. Przyprowadź znajomych!",
        ],
      },
      it: {
        title: "Sole dal vivo e serie della città",
        items: [
          "Sole dal vivo: un cielo sereno di giorno ora aiuta il fuoco, esattamente dove ci sono poche nuvole (l’acqua invecchia più in fretta, le sorgenti naturali d’acqua sono più deboli). Il contrario della pioggia.",
          "La classifica ora mostra per quanti giorni di fila almeno cinque persone hanno fatto punti nella tua città. Porta gente!",
        ],
      },
      pt: {
        title: "Sol ao vivo e sequência da cidade",
        items: [
          "Sol ao vivo: um céu limpo de dia agora ajuda o fogo, exatamente onde quase não há nuvens (a água envelhece mais rápido, as fontes naturais de água ficam mais fracas). O contrário da chuva.",
          "O ranking agora mostra quantos dias seguidos pelo menos cinco pessoas fizeram pontos na sua cidade. Traga a galera!",
        ],
      },
    },
  },
  {
    id: "2026-10-10",
    rules: true,
    text: {
      de: {
        title: "Wochenserie und Regen live",
        items: [
          "Spielst du an drei Tagen einer Woche, ist die Woche geschafft und deine Serie wächst (unter deinem Namen und in der Rangliste). Ein Spieltag: drei Eroberungen, eine Herausforderung, ein Fundstück oder eine Ortsbewertung. Abzeichen für 2, 4 und 8 Wochen.",
          "Eine verpasste Woche je Kampagne wird verziehen; zwischen Kampagnen ruht die Serie.",
          "Ist an deinem Standort schon alles eures, sagt dir „Erobern“ jetzt, wo die nächste Front liegt.",
          "Regen live: Wo es Regendaten gibt, zählt der Regen genau dort, wo es gerade regnet (Feuer altert schneller, natürliche Feuerquellen brennen schwächer), statt den ganzen Tag in der ganzen Stadt.",
          "Ist schon ein Herd oder Brunnen in der Nähe, stärkt „Erobern“ jetzt eine eigene Kreuzung direkt an der Front.",
        ],
      },
      en: {
        title: "Weekly streak and live rain",
        items: [
          "Play on three days of a week and the week is done, and your streak grows (under your name and in the leaderboard). A play day: three claims, a challenge, a find or a place rating. Badges for 2, 4 and 8 weeks.",
          "One missed week per campaign is forgiven; between campaigns the streak pauses.",
          "If everything around you is already yours, “Claim” now tells you where the nearest front is.",
          "Live rain: where there is rain data, rain counts exactly where it is raining now (fire ages faster, natural fire sources burn weaker) instead of all day across the whole city.",
          "If a hearth or well is already nearby, “Claim” now reinforces one of your junctions right at the front.",
        ],
      },
      fr: {
        title: "Série hebdomadaire et pluie en direct",
        items: [
          "Joue trois jours dans une semaine et la semaine est réussie&nbsp;: ta série grandit (sous ton nom et dans le classement). Un jour de jeu&nbsp;: trois conquêtes, un défi, une trouvaille ou un avis sur un lieu. Badges pour 2, 4 et 8&nbsp;semaines.",
          "Une semaine manquée par campagne est pardonnée&nbsp;; entre deux campagnes, la série est en pause.",
          "Si tout est déjà à toi autour de toi, «&nbsp;Conquérir&nbsp;» t’indique maintenant où est le front le plus proche.",
          "Pluie en direct&nbsp;: là où il y a des données de pluie, la pluie compte exactement là où il pleut (le feu vieillit plus vite, les sources de feu naturelles brûlent plus faiblement), au lieu de toute la journée dans toute la ville.",
          "S’il y a déjà un foyer ou un puits tout près, «&nbsp;Conquérir&nbsp;» renforce maintenant un de tes carrefours juste sur le front.",
        ],
      },
      es: {
        title: "Racha semanal y lluvia en directo",
        items: [
          "Si juegas tres días en una semana, la semana está lograda y tu racha crece (bajo tu nombre y en la clasificación). Un día de juego: tres conquistas, un desafío, un hallazgo o una valoración de un lugar. Insignias por 2, 4 y 8 semanas.",
          "Se perdona una semana perdida por campaña; entre campañas la racha descansa.",
          "Si a tu alrededor ya todo es vuestro, «Conquistar» te dice ahora dónde está el frente más cercano.",
          "Lluvia en directo: donde hay datos de lluvia, la lluvia cuenta justo donde está lloviendo (el fuego envejece más rápido, las fuentes de fuego naturales arden más débiles), en vez de todo el día en toda la ciudad.",
          "Si ya hay un hogar o un pozo cerca, «Conquistar» refuerza ahora un cruce tuyo justo en el frente.",
        ],
      },
      pl: {
        title: "Seria tygodniowa i deszcz na żywo",
        items: [
          "Grasz trzy dni w tygodniu – tydzień zaliczony, a twoja seria rośnie (pod twoim imieniem i w rankingu). Dzień gry: trzy zdobycia, wyzwanie, znalezisko lub ocena miejsca. Odznaki za 2, 4 i 8 tygodni.",
          "Jeden opuszczony tydzień na kampanię jest wybaczany; między kampaniami seria czeka.",
          "Jeśli wokół ciebie wszystko już jest wasze, „Zdobądź” pokazuje teraz, gdzie jest najbliższy front.",
          "Deszcz na żywo: tam, gdzie są dane o deszczu, deszcz liczy się dokładnie tam, gdzie teraz pada (ogień starzeje się szybciej, naturalne źródła ognia płoną słabiej), zamiast przez cały dzień w całym mieście.",
          "Jeśli w pobliżu jest już palenisko lub studnia, „Zdobądź” wzmacnia teraz twoje skrzyżowanie tuż przy froncie.",
        ],
      },
      it: {
        title: "Serie settimanale e pioggia dal vivo",
        items: [
          "Se giochi tre giorni in una settimana, la settimana è fatta e la tua serie cresce (sotto il tuo nome e in classifica). Un giorno di gioco: tre conquiste, una sfida, un ritrovamento o una valutazione di un luogo. Distintivi per 2, 4 e 8 settimane.",
          "Una settimana persa per campagna viene perdonata; tra le campagne la serie è in pausa.",
          "Se intorno a te è già tutto vostro, «Conquista» ora ti dice dov’è il fronte più vicino.",
          "Pioggia dal vivo: dove ci sono dati sulla pioggia, la pioggia conta esattamente dove sta piovendo (il fuoco invecchia più in fretta, le sorgenti naturali di fuoco bruciano più deboli), invece che tutto il giorno in tutta la città.",
          "Se c’è già un focolare o un pozzo vicino, «Conquista» ora rinforza un tuo incrocio proprio sul fronte.",
        ],
      },
      pt: {
        title: "Sequência semanal e chuva ao vivo",
        items: [
          "Se você jogar três dias numa semana, a semana está feita e a sua sequência cresce (abaixo do seu nome e no ranking). Um dia de jogo: três conquistas, um desafio, um achado ou uma avaliação de lugar. Insígnias para 2, 4 e 8 semanas.",
          "Uma semana perdida por campanha é perdoada; entre campanhas a sequência fica pausada.",
          "Se tudo em volta de você já é de vocês, “Conquistar” agora diz onde fica o front mais próximo.",
          "Chuva ao vivo: onde há dados de chuva, a chuva conta exatamente onde está chovendo (o fogo envelhece mais rápido, as fontes naturais de fogo queimam mais fracas), em vez de o dia todo na cidade toda.",
          "Se já houver uma fogueira ou um poço por perto, “Conquistar” agora reforça um cruzamento seu bem no front.",
        ],
      },
    },
  },
  {
    id: "2026-10-09",
    rules: true,
    text: {
      de: {
        title: "Glut und Eis einkesseln",
        items: [
          "Steht eine Glut oder ein Eis an einer Kreuzung mit mindestens drei Straßen, die zwei Minuten lang ringsum von Quellen der anderen Seite gehalten wird, ist sie eingekesselt: Sie vergeht viermal so schnell, bis der Ring bricht. Wer den Ring hält, teilt sich 50 Punkte.",
          "Eingekesselte Quellen blinken auf der Karte; ist es deine, sagt dir das Spiel Bescheid.",
          "Neu beim Setzen einer Glut oder eines Eises: Du kannst gleich eine Inschrift wählen.",
        ],
      },
      en: {
        title: "Surrounding embers and ice",
        items: [
          "If embers or ice stand at a junction with at least three roads that the other side's sources hold all around for two minutes, they are surrounded: they fade four times as fast until the ring breaks. Those holding the ring share 50 points.",
          "Surrounded sources blink on the map; if it's yours, the game tells you.",
          "New when you place embers or ice: you can pick a tag line right away.",
        ],
      },
      fr: {
        title: "Encercler braise et glace",
        items: [
          "Si une braise ou une glace se trouve à un carrefour d’au moins trois rues tenu tout autour par des sources de l’autre camp pendant deux minutes, elle est encerclée&nbsp;: elle s’éteint quatre fois plus vite jusqu’à ce que l’anneau cède. Ceux qui tiennent l’anneau se partagent 50&nbsp;points.",
          "Les sources encerclées clignotent sur la carte&nbsp;; si c’est la tienne, le jeu te prévient.",
          "Nouveau quand tu poses une braise ou une glace&nbsp;: tu peux choisir tout de suite une inscription.",
        ],
      },
      es: {
        title: "Rodear brasas y hielo",
        items: [
          "Si una brasa o un hielo está en un cruce de al menos tres calles que fuentes del otro bando rodean durante dos minutos, queda rodeado: se apaga cuatro veces más rápido hasta que se rompa el anillo. Quienes sostienen el anillo se reparten 50 puntos.",
          "Las fuentes rodeadas parpadean en el mapa; si es la tuya, el juego te avisa.",
          "Nuevo al colocar una brasa o un hielo: puedes elegir una inscripción enseguida.",
        ],
      },
      pl: {
        title: "Otaczanie żaru i lodu",
        items: [
          "Jeśli żar lub lód stoi na skrzyżowaniu co najmniej trzech ulic, które przez dwie minuty dookoła trzymają źródła drugiej strony, jest otoczony: gaśnie cztery razy szybciej, dopóki pierścień nie pęknie. Trzymający pierścień dzielą się 50 punktami.",
          "Otoczone źródła migają na mapie; jeśli to twoje, gra cię powiadomi.",
          "Nowość przy stawianiu żaru lub lodu: od razu możesz wybrać napis.",
        ],
      },
      it: {
        title: "Accerchiare Brace e Ghiaccio",
        items: [
          "Se una Brace o un Ghiaccio si trova a un incrocio di almeno tre strade tenuto tutto intorno da sorgenti dell’altra squadra per due minuti, è accerchiato: si consuma quattro volte più in fretta finché l’anello non si rompe. Chi tiene l’anello si divide 50 punti.",
          "Le sorgenti accerchiate lampeggiano sulla mappa; se è la tua, il gioco ti avvisa.",
          "Novità quando piazzi una Brace o un Ghiaccio: puoi scegliere subito un’iscrizione.",
        ],
      },
      pt: {
        title: "Cercar Brasa e Gelo",
        items: [
          "Se uma Brasa ou um Gelo está num cruzamento de pelo menos três ruas que fontes do outro time mantêm cercado por dois minutos, ele fica cercado: se desgasta quatro vezes mais rápido até o anel se romper. Quem mantém o anel divide 50 pontos.",
          "As fontes cercadas piscam no mapa; se for a sua, o jogo avisa você.",
          "Novidade ao colocar uma Brasa ou um Gelo: você já pode escolher uma inscrição na hora.",
        ],
      },
    },
  },
  {
    id: "2026-10-08-3",
    rules: true,
    text: {
      de: {
        title: "Stufen und Herausforderungen",
        items: [
          "Du sammelst Erfahrung und steigst in Stufen auf: Die Zahl auf deinem Punkt oben links ist deine Stufe.",
          "Jede Stufe bringt eine Fähigkeit (ab Stufe 2 Weitblick: eine Eroberung bis 160 m weit) und eine Glut bzw. ein Eis mehr.",
          "Das Spiel schlägt dir ab und zu eine Herausforderung vor, bis zu vier am Tag. Stufen gelten je Kampagne; Abzeichen bleiben. Mehr unter „So geht's“.",
          "Ab Stufe 2 bekommt deine Glut bzw. dein Eis eine Inschrift, die alle auf der Karte sehen: in der Rangliste unter „Meine Glut“ bzw. „Mein Eis“.",
        ],
      },
      en: {
        title: "Levels and challenges",
        items: [
          "You collect experience and rise in levels: the number on your dot at the top left is your level.",
          "Each level brings an ability (from level 2 Far sight: one claim up to 160 m away) and one more embers or ice.",
          "Now and then the game suggests a challenge, up to four a day. Levels count per campaign; badges stay. More under “How to play”.",
          "From level 2 your embers or ice can carry a tag line everyone sees on the map: in the leaderboard under “My embers” or “My ice”.",
        ],
      },
      fr: {
        title: "Niveaux et défis",
        items: [
          "Tu gagnes de l’expérience et montes de niveau&nbsp;: le chiffre sur ton point en haut à gauche est ton niveau.",
          "Chaque niveau apporte une capacité (dès le niveau 2 Longue vue&nbsp;: une conquête jusqu’à 160&nbsp;m) et une braise ou une glace de plus.",
          "De temps en temps, le jeu te propose un défi, jusqu’à quatre par jour. Les niveaux valent par campagne&nbsp;; les badges restent. Plus dans «&nbsp;Comment jouer&nbsp;».",
          "Dès le niveau 2, tes braises ou ta glace peuvent porter une inscription visible par tous sur la carte&nbsp;: dans le classement, sous «&nbsp;Mes braises&nbsp;» ou «&nbsp;Ma glace&nbsp;».",
        ],
      },
      es: {
        title: "Niveles y desafíos",
        items: [
          "Acumulas experiencia y subes de nivel: el número en tu punto arriba a la izquierda es tu nivel.",
          "Cada nivel trae una habilidad (desde el nivel 2 Vista lejana: una conquista hasta 160 m) y una brasa o un hielo más.",
          "De vez en cuando el juego te propone un desafío, hasta cuatro al día. Los niveles valen por campaña; las insignias se quedan. Más en «Cómo jugar».",
          "Desde el nivel 2 tus brasas o tu hielo pueden llevar una inscripción que todos ven en el mapa: en la clasificación, en «Mis brasas» o «Mi hielo».",
        ],
      },
      pl: {
        title: "Poziomy i wyzwania",
        items: [
          "Zbierasz doświadczenie i awansujesz: liczba na twojej kropce w lewym górnym rogu to twój poziom.",
          "Każdy poziom daje umiejętność (od poziomu 2 Dalekowzroczność: jedno zdobycie do 160 m) i jeden żar lub lód więcej.",
          "Od czasu do czasu gra proponuje wyzwanie, najwyżej cztery dziennie. Poziomy liczą się na kampanię; odznaki zostają. Więcej w „Jak grać”.",
          "Od poziomu 2 twój żar lub lód może mieć napis widoczny dla wszystkich na mapie: w rankingu pod „Mój żar” lub „Mój lód”.",
        ],
      },
    },
  },
  {
    id: "2026-10-08-2",
    rules: true,
    text: {
      de: {
        title: "Ringe brechen, zwei Dauerquellen",
        items: [
          "Bricht deine Seite den Ring einer Fläche, die die Gegenseite eine Weile gehalten hat, gibt es Punkte, je größer die Fläche, desto mehr.",
          "Du kannst jetzt zwei Gluten bzw. zwei Eis behalten. Sind beide gesetzt, fragt das Spiel beim Verlegen, welche. Deine stehen in der Rangliste unter „Meine Glut“ bzw. „Mein Eis“.",
        ],
      },
      en: {
        title: "Breaking rings, two permanent sources",
        items: [
          "If your side breaks the ring of an area the other side held for a while, you get points, more for bigger areas.",
          "You can now keep two embers or two ices. With both placed, the game asks which one to move. Yours are listed in the leaderboard under “My embers” or “My ice”.",
        ],
      },
      fr: {
        title: "Briser les anneaux, deux sources permanentes",
        items: [
          "Si ton camp brise l’anneau d’une surface que l’autre camp a tenue un moment, tu gagnes des points, plus pour les grandes surfaces.",
          "Tu peux maintenant garder deux braises ou deux glaces. Quand les deux sont posées, le jeu demande laquelle déplacer. Les tiennes figurent dans le classement sous « Mes braises » ou « Ma glace ».",
        ],
      },
      es: {
        title: "Romper anillos, dos fuentes permanentes",
        items: [
          "Si tu bando rompe el anillo de una superficie que el otro bando mantuvo un rato, ganas puntos, más cuanto más grande sea.",
          "Ahora puedes guardar dos brasas o dos hielos. Si ya están los dos, el juego pregunta cuál mover. Los tuyos aparecen en la clasificación en «Mis brasas» o «Mi hielo».",
        ],
      },
      pl: {
        title: "Przerywanie pierścieni, dwa stałe źródła",
        items: [
          "Jeśli twoja strona przerwie pierścień obszaru, który druga strona przez chwilę utrzymywała, dostajesz punkty, tym więcej, im większy obszar.",
          "Możesz teraz zachować dwa żary lub dwa lody. Gdy oba są ustawione, gra pyta, który przenieść. Twoje są w rankingu pod „Mój żar” lub „Mój lód”.",
        ],
      },
    },
  },
  {
    id: "2026-10-08",
    rules: true,
    text: {
      de: {
        title: "Flächen",
        items: [
          "Gehören die Straßen rund um einen Block (fast) ganz einer Seite, füllt sich die Fläche leicht in ihrer Farbe.",
          "Gehaltene Flächen bringen jede Minute Punkte, je größer, desto mehr. Sie gehen an alle, deren Quellen den Rand färben.",
          "Quellen am Rand einer gehaltenen Fläche verblassen nur halb so schnell. Wer einen Block schließt, muss seltener nachlegen; die Gegenseite muss den Ring aufbrechen.",
        ],
      },
      en: {
        title: "Areas",
        items: [
          "When the streets around a block (almost) all belong to one side, the area fills lightly in its colour.",
          "Held areas pay points every minute, the bigger the more. They go to everyone whose sources colour the edge.",
          "Sources on the edge of a held area fade only half as fast. Close a block and you need fewer top-ups; the other side has to break the ring.",
        ],
      },
      fr: {
        title: "Surfaces",
        items: [
          "Quand les rues autour d’un pâté de maisons appartiennent (presque) toutes à un camp, la surface se remplit légèrement de sa couleur.",
          "Les surfaces tenues rapportent des points chaque minute, d’autant plus qu’elles sont grandes. Ils vont à tous ceux dont les sources colorent le pourtour.",
          "Les sources au bord d’une surface tenue pâlissent deux fois moins vite. Qui ferme un pâté de maisons doit moins raviver&nbsp;; l’autre camp doit briser l’anneau.",
        ],
      },
      es: {
        title: "Superficies",
        items: [
          "Cuando las calles alrededor de una manzana pertenecen (casi) todas a un bando, la superficie se rellena suavemente con su color.",
          "Las superficies mantenidas dan puntos cada minuto, más cuanto más grandes. Van a todos cuyas fuentes colorean el borde.",
          "Las fuentes en el borde de una superficie mantenida se debilitan la mitad de rápido. Quien cierra una manzana necesita reforzar menos; el otro bando tiene que romper el anillo.",
        ],
      },
      pl: {
        title: "Obszary",
        items: [
          "Gdy ulice wokół kwartału należą (prawie) w całości do jednej strony, obszar lekko wypełnia się jej kolorem.",
          "Utrzymywane obszary co minutę dają punkty, tym więcej, im są większe. Dostają je wszyscy, których źródła barwią brzeg.",
          "Źródła na brzegu utrzymywanego obszaru słabną o połowę wolniej. Kto zamknie kwartał, rzadziej musi odnawiać; druga strona musi przerwać pierścień.",
        ],
      },
    },
  },
  {
    id: "2026-10-06",
    rules: true,
    text: {
      de: {
        title: "Wetter, Dauerquellen, Nachbarstädte",
        items: [
          "Das Wetter spielt mit: Regen hilft dem Wasser, Sonne und Wärme dem Feuer, Frost lässt Wasser bergauf kriechen. Das Symbol oben neben dem Fragezeichen zeigt, wem es heute hilft.",
          "Verblasste Glut und verblasstes Eis bleiben stärker und färben ihre Straßen weiter ein. Die Karte zeigt, wann sie ohne Auffrischen erlöschen.",
          "Wettertage: Die Ziele richten sich nach den letzten Wochen in deiner Stadt. Schafft keine Seite ihr Ziel, gewinnt die, die ihm näher kam.",
          "Nachbarstädte erscheinen am Kartenrand mit Grenze und Namen.",
        ],
      },
      en: {
        title: "Weather, permanent sources, neighbouring towns",
        items: [
          "The weather joins in: rain helps Water, sun and warmth help Fire, frost lets water creep uphill. The symbol at the top next to the question mark shows whom it helps today.",
          "Faded embers and ice stay stronger and keep colouring their streets. The card shows when they go out without a top-up.",
          "Weather days: the targets follow the last weeks in your town. If neither side reaches its target, the one that got closer wins.",
          "Neighbouring towns appear at the edge of the map with their border and name.",
        ],
      },
      fr: {
        title: "Météo, sources permanentes, villes voisines",
        items: [
          "La météo s’en mêle&nbsp;: la pluie aide l’Eau, le soleil et la chaleur aident le Feu, le gel fait grimper l’eau. Le symbole en haut, à côté du point d’interrogation, montre qui elle aide aujourd’hui.",
          "Les braises et la glace pâlies restent plus fortes et colorent toujours leurs rues. La fiche indique quand elles s’éteignent sans être ravivées.",
          "Jours de météo&nbsp;: les objectifs suivent les dernières semaines dans ta ville. Si aucun camp n’atteint le sien, celui qui s’en est le plus approché gagne.",
          "Les villes voisines apparaissent au bord de la carte avec leur limite et leur nom.",
        ],
      },
      es: {
        title: "Clima, fuentes permanentes, ciudades vecinas",
        items: [
          "El clima participa: la lluvia ayuda al Agua, el sol y el calor al Fuego, la helada hace que el agua suba las cuestas. El símbolo de arriba, junto al signo de interrogación, muestra a quién ayuda hoy.",
          "Las brasas y el hielo debilitados siguen siendo más fuertes y colorean sus calles. La ficha muestra cuándo se apagan si no los refuerzas.",
          "Días de tiempo: las metas siguen las últimas semanas en tu ciudad. Si ningún bando alcanza la suya, gana el que más se acercó.",
          "Las ciudades vecinas aparecen en el borde del mapa con su límite y su nombre.",
        ],
      },
      pl: {
        title: "Pogoda, stałe źródła, sąsiednie miasta",
        items: [
          "Pogoda ma znaczenie: deszcz pomaga Wodzie, słońce i ciepło Ogniowi, mróz sprawia, że woda pnie się pod górę. Symbol u góry obok znaku zapytania pokazuje, komu dziś pomaga.",
          "Osłabiony żar i lód pozostają silniejsze i nadal barwią swoje ulice. Karta pokazuje, kiedy zgasną bez odnowienia.",
          "Dni pogody: cele zależą od ostatnich tygodni w twoim mieście. Jeśli żadna strona nie osiągnie celu, wygrywa ta, która była bliżej.",
          "Sąsiednie miasta widać na skraju mapy z granicą i nazwą.",
        ],
      },
    },
  },
];

const KEY = KEYS.newsSeen;

/** Entries for this city: those without `regions`, and its own. */
const here = () => NEWS.filter((e) => !e.regions || e.regions.includes(citySlug));

function seen(id: string) {
  save(KEY, id);
}

/** Played before: the intro was seen on an earlier visit (main.ts INTRO_KEY), read before this visit's intro. */
const returning = load(KEYS.intro) !== null;

export function setupNews(t: (k: "news.title" | "news.rules" | "notice.more" | "news.chron" | "news.older") => string) {
  const box = $("news");
  const latest = NEWS[0]?.id ?? "";

  function show(entries: Entry[]) {
    const notices = activeNotices();
    if (!entries.length && !notices.length) return;
    const list = $("news-list");
    // The chronicle first: what happened in the campaigns.
    const chron = document.createElement("p");
    chron.className = "news-chron";
    chron.append(Object.assign(document.createElement("a"), { href: withRegion("/chronik.html"), textContent: t("news.chron") }));
    // An announced maintenance window (maintenance.ts).
    const maint = maintenanceLine();
    const mp = maint ? Object.assign(document.createElement("p"), { className: "news-maint", textContent: maint }) : null;
    list.replaceChildren(
      chron,
      ...(mp ? [mp] : []),
      // The city's news flashes first (notices.ts).
      ...notices.map((n) => {
        const x = noticeText(n);
        const sec = document.createElement("section");
        sec.className = "news-notice";
        const h = document.createElement("h3");
        h.textContent = x.title;
        sec.append(h, ...paragraphs(x.text));
        if (n.url) {
          const p = document.createElement("p");
          const a = Object.assign(document.createElement("a"), { href: n.url, textContent: t("notice.more"), target: "_blank", rel: "noopener noreferrer" });
          p.append(a);
          sec.append(p);
        }
        return sec;
      }),
      // The newest open; older ones (missed, or all from the settings)
      // folded below it, one line each.
      ...entries.map((e, i) => {
        const x = e.text[lang] ?? e.text.en ?? e.text.de;
        const sec = document.createElement(i ? "details" : "section");
        const h = document.createElement("h3");
        h.textContent = x.title;
        if (e.rules) {
          const tag = document.createElement("span");
          tag.className = "news-rules";
          tag.textContent = t("news.rules");
          h.append(" ", tag);
        }
        const ul = document.createElement("ul");
        for (const it of x.items) {
          const li = document.createElement("li");
          // Entities only (&nbsp;), no markup.
          li.innerHTML = it.replace(/</g, "&lt;");
          ul.append(li);
        }
        if (i) {
          const sum = document.createElement("summary");
          sum.append(h);
          sec.append(sum, ul);
        } else sec.append(h, ul);
        return sec;
      }),
    );
    if (entries.length > 1) {
      const older = document.createElement("p");
      older.className = "news-older";
      older.textContent = t("news.older");
      list.querySelector("details")?.before(older);
    }
    box.hidden = false;
    seen(latest);
  }

  $("news-close").onclick = () => (box.hidden = true);
  $("news-open").onclick = () => {
    ($("board-close") as HTMLButtonElement).click();
    show(here());
  };

  let checked = false;
  return {
    /** After the first welcome: unseen entries, once. */
    check() {
      if (checked) return;
      checked = true;
      const last = load(KEY);
      // New here (no game yet): nothing to catch up on.
      if (last === null && !returning) return seen(latest);
      const fresh = last === null ? here().slice(0, 1) : here().filter((e) => e.id > last);
      show(fresh);
    },
  };
}

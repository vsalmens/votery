# Votery

Suljettu lippuäänestys yhdistyksen hybridikokoukseen (läsnä + Zoom). Äänestäjä saa
kertakäyttökoodin, hakee sillä sokeasti allekirjoitetun lipun, äänestää lipulla ja
tarkistaa äänensä julkiselta taululta. Palvelin ei näe ääniä eikä pysty yhdistämään
ääntä koodiin.

- Sivu: <https://vsalmens.github.io/votery/> (yksi itsenäinen `index.html`)
- Palvelin: yksi Cloudflare Worker ja yksi Durable Object (SQLite), `src/worker/index.js`
- Kokouksen ajo-ohje: [AJO-OHJE.md](AJO-OHJE.md)

Omaa kryptografiaa ei ole. Käytössä ovat:

| Tehtävä | Toteutus |
|---|---|
| Sokea allekirjoitus | `@cloudflare/blindrsa-ts`, RSABSSA-SHA384-PSS-Randomized (RFC 9474), RSA-2048, oma avain joka kierrokselle |
| Äänen salaus | libsodium sealed box kahdesti: ensin laskijalle B, sitten laskijalle A |
| Lipun allekirjoitus | WebCrypto ECDSA P-256, yksityinen avain ei vietävissä |
| Tiivisteet | WebCrypto SHA-256 |

## Näkymät

| Osoite | Kenelle |
|---|---|
| `…/votery/` | Äänestäjä: koodi, lippu, äänestä, tulostaulu |
| `…/votery/#/taulu` | Tulostaulu: tulos, lukumäärät, kaikki äänet tunnisteen mukaan |
| `…/votery/#/tarkastus` | Tarkastus: onko koodia käytetty, lukumäärät kierroksittain, sivun vertailu repon lähdekoodiin |
| `…/votery/#/kokous` | Heijastettava yhteinen näkymä ja puheenjohtajan komennot |
| `…/votery/#/laskija` | Ääntenlaskija: avainten luonti ja lukon avaaminen |
| `…/votery/#/yhteislaite` | Kokoustilan yhteinen laite kännykättömille: yksi käynti lipunhaun aikana |
| `…/votery/#/koodit` | Koodien jakaja: koodien luonti ja tulostus (ei heijasteta) |

## Protokolla

0. **Avaimet.** Laskijat A ja B luovat laitteillaan avaimen jokaiselle kierrokselle.
   Kierrosavain on kahdeksan suomen sanaa (noin 103 bittiä), joista avainpari
   johdetaan libsodiumilla. Palvelin saa vain julkiset avaimet. Puheenjohtaja
   vahvistaa avainjoukon kolmen sanan tunnisteen, jonka laskija lukee ääneen.
1. **Koodit.** `npm run codes` luo neljän sanan koodit (noin 51 bittiä). Palvelimelle
   menee koodista SHA-256-tiiviste, laji ja kolmen sanan tarkiste.
2. **Lipun haku.** Selain luo kertakäyttöisen avainparin; lipputunniste on sen
   julkinen avain. Selain sokaisee tunnisteen ja lähettää `{koodi, kierros, sokaistu
   viesti}`. Palvelin tarkistaa ja merkitsee koodin käytetyksi yhdessä atomisessa
   vaiheessa ja palauttaa sokean allekirjoituksen. Sama pyyntö uudelleen (katkennut
   yhteys) saa saman vastauksen; eri pyyntö samalla koodilla hylätään.
3. **Äänestys.** Puheenjohtaja avaa äänestyksen erikseen, kun liput on haettu. Selain
   täyttää valinnan 64 tavuun, salaa B:lle ja A:lle, allekirjoittaa lipun avaimella,
   odottaa satunnaisesti 0–20 s ja lähettää `{lipputunniste, sokea allekirjoitus,
   salattu ääni, allekirjoitus}` ilman koodia. Kuittauksen jälkeen selain tuhoaa
   lipun yksityisen avaimen.
4. **Sulkeminen.** Kierros lukitaan pysyvästi, palvelin hylkää kirjoitukset ja
   poistaa kierroksen RSA-yksityisavaimen.
5. **Laskenta.** Laskijat avaavat lukkonsa eli julkaisevat kierroksen yksityisen
   avaimensa: painikkeella omalta laitteeltaan tai lukemalla kahdeksan sanaa ääneen,
   jolloin puheenjohtaja kirjoittaa ne. Tämä onnistuu vain suljetulla kierroksella.
   Puheenjohtajan laskentakomento tuo tuloksen näkyviin kaikille yhtä aikaa. Taulu purkaa ja laskee äänet
   selaimessa, ja kuka tahansa voi toistaa laskennan.
6. **Tarkistus.** Äänestäjä näkee oman rivinsä korostettuna ja sen, että hänen
   koodinsa on kierroksen käytettyjen listalla.

Kelvoton purettu ääni (väärä muoto, yli K valintaa, sama vaihtoehto kahdesti,
valinnat väärässä järjestyksessä) lasketaan hylätyksi. Valinnat tallennetaan aina
nousevassa järjestyksessä, jotta järjestyksellä ei voi merkitä ääntä.

### Tietokanta

Viisi taulua, kaikki `WITHOUT ROWID`, joten lisäysjärjestys ei tallennu. Ei
aikaleimoja, ei IP-osoitteita, ei lokitusta (`observability` pois päältä).

- `codes(auth, kind, chk)` ja `used(round, auth, bhash)`: koodit ja niiden käyttö
- `votes(round, ticket, prefix, bsig, ct, sig)`: äänet
- `rounds`, `meta`: kierrosten tila ja avaimet

Koodi- ja äänitauluilla ei ole yhteistä kenttää. `bhash` on sokaistun viestin
tiiviste; sokaisu on täydellinen, joten se ei yhdisty lipputunnisteeseen edes
RSA-yksityisavaimella.

## Uhkamalli

**Mitä järjestelmä takaa, jos sivu on tarkistettu ja laskijat A ja B eivät toimi yhdessä:**

- Palvelin, ylläpitäjä ja puheenjohtaja eivät näe äänten sisältöä ennen avainten luovutusta.
- Kukaan ei voi yhdistää ääntä koodiin tietokannan sisällöstä.
- Yhdellä koodilla saa yhden lipun per kierros ja yhdellä lipulla yhden äänen.
- Jokainen äänestäjä voi tarkistaa, että hänen äänensä on mukana ja oikein, ja kuka
  tahansa voi toistaa laskennan.

**Mitä se ei estä:**

- **Verkkotason IP- ja ajoituskorrelaatio.** Cloudflare ja verkon tarkkailija näkevät,
  mistä osoitteesta lippu haettiin ja ääni lähetettiin. Erillinen äänestysvaihe ja
  0–20 s satunnaisviive vaikeuttavat yhdistämistä mutta eivät estä sitä. Durable
  Objectin palautushistoria (point-in-time recovery) säilyy Cloudflarella 30 päivää.
- **Vierestä katsominen** ja ruudun kuvaaminen.
- **Muokattu selain tai haittaohjelma**, joka kopioi lipun avaimen tai valinnan.
- **Merkitty ääni monivalinnassa.** Harvinainen valintayhdistelmä voi toimia
  tunnisteena, jolla äänen voi osoittaa toiselle.
- **Hukattu ääntenlaskijan avain.** Kierroksen ääniä ei voi avata; kierros uusitaan.
- **Laitteelta kadonnut lippu** (tyhjennetty selain, yksityinen selaus, vaihdettu
  laite). Ääni menetetään.
- **Anastettu koodi.** Oikea omistaja saa ilmoituksen "koodi on jo käytetty";
  kierros uusitaan.
- **Tavallisella koodilla äänestävä esteellinen.** Havaitaan käytettyjen koodien
  listalta, jos esteellinen näyttää tarkisteensa; kierros uusitaan.
- **Palvelimen tekaisemat liput.** Palvelin voisi allekirjoittaa lippuja itselleen.
  Tämä näkyy vain lukumääristä: haettuja lippuja on enemmän kuin kirjattuja
  läsnäolijoita, tai ääniä enemmän kuin lippuja. Siksi läsnäolijamäärä kirjataan
  joka kierroksella ja yhteinen näkymä varoittaa ylityksestä.
- **Palvelimen pudottama ääni.** Äänestäjä huomaa sen taululta, mutta ei voi
  todistaa sitä muille. Kierros uusitaan.
- **RSA-avaimen tuhoamista ei voi todentaa.** Suljetulle kierrokselle ei kuitenkaan
  hyväksytä ääniä, joten vuotaneesta avaimesta ei ole hyötyä rehelliselle palvelimelle.
- **Laskijat A ja B yhdessä palvelimen ylläpitäjän kanssa** voisivat avata ääniä
  ennen sulkemista. Valitse laskijat eri leireistä.
- **Koodin tarkisteen murtaminen.** Julkinen tarkiste on 39-bittinen ja suolattu.
  Raskaalla laskennalla siitä saa tuhansia ehdokaskoodeja, joita pitäisi kokeilla
  palvelimella; väärät yritykset näkyvät yhteisen näkymän laskurissa.
- **Eri sivu eri kävijälle.** GitHub Pages voisi tarjoilla jollekulle eri tiedoston.
  Tiivistevertailu suojaa vain sitä, joka vertaa.
- **Yhteislaite näkee käyttäjiensä valinnat.** Tila `#/yhteislaite` hakee lipun ja
  ottaa valinnan samalla käynnillä, salaa äänen ja lähettää sen vasta äänestyksen
  avauduttua, joten palvelimelle nämä äänestäjät näyttävät samalta kuin muut. Itse
  laitteeseen ja sen valvojaan on kuitenkin luotettava, ja sammunut laite hukkaa
  jonossa olevat äänet.
- **Koodien jakaja voi tietää, kuka sai minkä koodin.** Kulhosta nostettaessa ei,
  mutta Zoom-yksityisviestissä kyllä. Koodista ei silti pääse ääneen; jakaja näkisi
  vain käytettyjen listalta, haettiinko koodilla lippu.
- **Hallintasalaisuuden haltija** voi avata ja sulkea kierroksia väärään aikaan,
  mutta ei näe ääniä eikä voi muuttaa lukittua sisältöä.
- **Palvelunesto.** Julkista rajapintaa voi kuormittaa kuka tahansa.
- **Pakottaminen ja äänten osto.** Sivulla ei ole toimintoa lipun omistuksen
  todistamiseen, mutta äänestäjä voi näyttää ruutuaan.

## Tiivistevertailu

Julkaistu sivu vastaan commit:

```sh
git clone https://github.com/vsalmens/votery && cd votery
git checkout <commit>
curl -s https://vsalmens.github.io/votery/ | shasum -a 256
git show HEAD:index.html | shasum -a 256
```

Commitoitu sivu vastaan lähdekoodi (toistettava build, lukitut riippuvuudet):

```sh
npm ci
npm run verify
```

Näkymä `#/tarkastus` tekee ensimmäisen vertailun selaimessa ja näyttää tuloksen vihreänä
tai punaisena. Se on mukavuustarkistus: väärennetty sivu voisi näyttää vihreää, joten
riippumaton vertailu tehdään yllä olevilla komennoilla.

Selaimessa saman voi tehdä tallentamalla sivun lähteen (ei "koko sivua") ja
laskemalla tiedoston tiivisteen.

Workerin live-versio: Cloudflaren hallintapaneelissa Workers & Pages → votery →
Deployments näyttää version ja commitin, josta Workers Builds sen rakensi. Sama
komentoriviltä: `npx wrangler deployments list`.

## Käyttöönotto

1. **Worker (kerran).** Yhdistä tämä repo Cloudflaren Workers Buildsiin (Workers &
   Pages → votery → Settings → Build → Connect, deploy command `npx wrangler deploy`).
   Aseta ylläpitäjän varasalaisuus, vähintään 16 merkkiä:
   `npx wrangler secret put ADMIN_SECRET`
2. **Kaikki muu tehdään sivulta**, näkymässä `#/kokous` kohdassa Puheenjohtaja →
   Kokouksen hallinta:
   - **Vaihda hallintasalaisuus.** Sivulta asetettu salaisuus korvaa edellisen sivulta
     asetetun. Workerin `ADMIN_SECRET` kelpaa aina, joten se on ylläpitäjän varakeino,
     jos puheenjohtajan salaisuus unohtuu.
   - **Aloita uusi kokous.** Poistaa pysyvästi edellisen kokouksen koodit, äänet,
     tulokset ja avaimet ja luo tyhjät kierrokset. Uuden nimen pitää erota edellisestä.
   - **Lataa kokouksen aineisto.** JSON-tiedosto, jossa on kaikki julkinen tieto
     laskennan toistamiseen. Lataa se pöytäkirjan liitteeksi ennen uutta kokousta.

   `wrangler.jsonc`:n `ELECTION` ja `ROUNDS` ovat vain aivan ensimmäisen kokouksen alkuarvot.
3. **Sivu.** `config.json`: Workerin osoite. Aja `npm run build` ja commitoi
   `index.html`. GitHub Pages julkaisee haaran `main` juuresta; `.nojekyll` on repossa.
4. **Koodit kokouksen alussa:** näkymässä `#/koodit` annetaan määrät ja luodaan
   koodit selaimessa. Sama komentoriviltä:
   `VOTERY_ADMIN=… npm run codes -- --regular 40 --restricted 5`
   Koodeja voi luoda lisää milloin tahansa.

Sivu kysyy tilaa palvelimelta 2–5 sekunnin välein. Cloudflaren ilmaistilin raja on
100 000 pyyntöä päivässä, mikä riittää noin 40 osallistujan kolmen tunnin kokoukseen.
Isompaan kokoukseen tarvitaan Workers Paid.

## Testit

```sh
npm test               # 30 äänestäjän päästä päähän -testit, hylkäykset, tietokanta
npx playwright install chromium
npm run test:browser   # koko kokouksen kulku oikealla sivulla
```

## Sanalista

`wordlist/fi-7776.txt` on johdettu skriptillä `wordlist/derive.mjs` Kotuksen
Nykysuomen sanalistasta: perusmuodot, 3–8 kirjainta, ei loukkaavia, ei lähes
samoja (kahden sanan välillä vähintään kaksi näppäilyvirhettä, ä=a ja ö=o).
Yleisyys on valinnassa päämittari ja pituus toinen; taajuudet ovat Kielipankin
aineistosta. Lähteet ja lisenssit: [wordlist/LISENSSI.md](wordlist/LISENSSI.md).

## Lisenssi

Koodi: MIT ([LICENSE](LICENSE)). Sanalista: CC BY 4.0.

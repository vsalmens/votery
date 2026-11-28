# Votery

Suljettu lippuäänestys yhdistyksen hybridikokoukseen: osa paikalla, osa
videoneuvottelussa. Äänestäjä saa kertakäyttökoodin, vaihtaa sen lippuun ja äänestää
lipulla. Palvelin ei näe ääniä eikä pysty yhdistämään ääntä koodiin, ja kuka tahansa
voi laskea tuloksen itse.

- Sivu: <https://vsalmens.github.io/votery/>
- Kokouksen ajo-ohje: [AJO-OHJE.md](AJO-OHJE.md)
- Protokolla, uhkamalli ja käyttöönotto: [TEKNIIKKA.md](TEKNIIKKA.md)

## Mitä se lupaa

- **Yksi koodi, yksi ääni.** Vain äänioikeutetut äänestävät, kukin kerran.
- **Vaalisalaisuus.** Kukaan ei saa selville, kuka äänesti mitä.
- **Ei välituloksia.** Tulosta ei näe kukaan ennen kuin äänestys on suljettu.
- **Jokainen voi tarkistaa.** Tulosta ei tarvitse uskoa, sen voi laskea itse.

## Sama kuin paperilla

| Paperiäänestys | Votery |
|---|---|
| Virkailija merkitsee nimesi ääniluetteloon | Koodisi merkitään käytetyksi |
| Saat leimatun äänestyslipun | Saat leimatun lipun puhelimeesi |
| Lipussa ei ole nimeäsi | Lipussa ei ole koodiasi |
| Pudotat lipun uurnaan | Lähetät äänen lukittuna |
| Uurna avataan vasta lopuksi | Lukot avataan vasta sulkemisen jälkeen |
| Ääntenlaskijat laskevat | Kuka tahansa voi laskea |

## Äänestäjän kuusi vaihetta

1. **Saat koodin.** Neljä sanaa, esimerkiksi `pihka-sammal-kaste-nuotio`. Paikalla nostat
   lapun kulhosta, etänä saat koodin yksityisviestinä.
2. **Haet lipun.** Puhelimesi tekee lipun ja sulkee sen kuoreen. Palvelin leimaa kuoren
   näkemättä lippua ja merkitsee koodin käytetyksi.
3. **Äänestät lipulla, et koodilla.** Puhelin lukitsee äänen kahdella lukolla, yksi
   kummallekin ääntenlaskijalle, ja lähettää sen ilman koodia.
4. **Äänestys suljetaan.** Sen jälkeen palvelin ei ota vastaan ääniä eikä leimaa lippuja.
5. **Tulos lasketaan.** Vasta nyt ääntenlaskijat A ja B avaavat lukkonsa. Kumpikaan ei
   voi avata ääniä yksin.
6. **Tarkistat äänesi.** Näet oman äänesi ja kolmen sanan lipputunnisteesi omalta
   laitteeltasi ja saman rivin kokouksen heijastetusta listasta.

Julkisia listoja on kaksi: käytettyjen koodien tarkisteet sekä lipputunnisteet äänineen.
Niiden välillä ei ole yhteyttä, joten kukaan muu ei tiedä, mitkä kaksi riviä kuuluvat
yhteen.

## Kuka näkee mitä

| Kuka | Kuka sai minkä koodin | Mikä koodi käytettiin | Mitä äänet ovat | Kuka äänesti mitä |
|---|---|---|---|---|
| Koodien jakaja | Kyllä (etäosallistujat) | Kyllä | Lopuksi | Ei |
| Palvelimen ylläpitäjä | Ei | Kyllä | Lopuksi | Ei |
| Ääntenlaskijat A ja B | Ei | Kyllä | Lopuksi | Ei |
| Kuka tahansa jäsen | Ei | Kyllä | Lopuksi | Ei |

## Näkymät

| Osoite | Kenelle |
|---|---|
| `…/votery/` | Äänestys: koodi, lippu, ääni, tulos ja oma ääni |
| `…/votery/#/kokous` | Heijastettava yhteinen näkymä ja Hallinta |
| `…/votery/#/laskija` | Ääntenlaskija: roolin valinta ja lukon avaaminen |
| `…/votery/#/koodit` | Koodien luonti ja tulostus (ei heijasteta) |
| `…/votery/#/tarkastus` | Onko koodia käytetty, lukumäärät, sivun vertailu lähdekoodiin |
| `…/votery/#/yhteislaite` | Kokoustilan yhteinen laite niille, joilla ei ole omaa |

**Huoneet.** Samalla sivulla voi olla useita erillisiä kokouksia. Huone valitaan
osoitteella `…/votery/?nimi`, ja sillä on oma hallintasalasana, omat koodit, laskijat
ja kierrokset. Huoneet perustetaan päähuoneen Hallinnasta.

## Rajat

Malli olettaa, että sivu on tarkistettu ja etteivät ääntenlaskijat A ja B toimi yhdessä.
Se ei estä näitä:

- **Vierestä katsominen** ja ruudun kuvaaminen, kun joku äänestää.
- **Verkon tarkkailu.** Palvelun tarjoaja näkee, mistä osoitteesta lippu haettiin ja
  ääni lähetettiin. Erillinen äänestysvaihe ja satunnainen 0–20 sekunnin viive
  vaikeuttavat yhdistämistä mutta eivät estä sitä.
- **Muokattu selain tai haittaohjelma** äänestäjän laitteella.
- **Hukattu avain tai lippu.** Jos ääntenlaskija hukkaa avaimensa, kierros uusitaan. Jos
  äänestäjä tyhjentää selaimen tai vaihtaa laitetta lipun haun jälkeen, ääni jää antamatta.
- **Anastettu koodi.** Oikea omistaja saa ilmoituksen, ja kierros uusitaan.
- **Palvelimen tekaisemat tai pudottamat äänet.** Ne huomataan lukumääristä tai
  äänestäjän omalta laitteelta, ja kierros uusitaan.
- **Koodissa oleva vika.** Siksi kenraaliharjoitus, testit ja varasuunnitelma.

Täysi luettelo on tiedostossa [TEKNIIKKA.md](TEKNIIKKA.md#uhkamalli).

## Onko sivu se, mikä luvattiin?

Sivu on yksi tiedosto tässä repossa. Näkymä `#/tarkastus` vertaa selaimessa pyörivää
sivua siihen ja näyttää vihreää tai punaista. Riippumaton vertailu käsin:

```sh
curl -s https://vsalmens.github.io/votery/ | shasum -a 256
curl -s https://raw.githubusercontent.com/vsalmens/votery/main/index.html | shasum -a 256
```

Palvelimen koodia ulkopuolinen ei voi todentaa. Siksi malli on rakennettu niin, ettei
palvelimeen tarvitse luottaa.

## Toteutus lyhyesti

Omaa kryptografiaa ei ole.

| Tehtävä | Toteutus |
|---|---|
| Sokea allekirjoitus (lipun leima) | `@cloudflare/blindrsa-ts`, RFC 9474, oma avain joka kierrokselle |
| Äänen salaus (kaksi lukkoa) | libsodium sealed box kahdesti: ensin laskijalle B, sitten A:lle |
| Lipun allekirjoitus | WebCrypto ECDSA P-256 |
| Sivu | yksi itsenäinen `index.html`, toistettava build |
| Palvelin | yksi Cloudflare Worker ja Durable Object (SQLite): ei lokeja, IP-osoitteita eikä aikaleimoja |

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

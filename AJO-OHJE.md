# Ajo-ohje: suljettu lippuäänestys

Sivu: <https://vsalmens.github.io/votery/> · Yhteinen näkymä: `#/kokous` ·
Ääntenlaskija: `#/laskija` · Tarkastus: `#/tarkastus`

## Ennen kokousta (tarkastaja ja ylläpitäjä)

1. **Tiivistevertailu.** Näkymän `#/tarkastus` kohta Lähdekoodi näyttää vihreää, kun sivu
   vastaa repoa; painikkeesta aukeaa ohje käsin vertailuun. Tarkastaja vertaa julkaistun sivun tiivistettä repon commitiin
   (komennot README:ssä ja TEKNIIKKA.md:ssä) ja kirjaa commitin ja tiivisteen muistiin.
2. **Workerin versio.** Ylläpitäjä näyttää Cloudflaren Deployments-näkymästä, että
   live-versio on rakennettu samasta commitista.
3. Ylläpitäjä antaa hallintasalasanan puheenjohtajalle. Puheenjohtaja aloittaa näkymässä
   `#/kokous` (Hallinta → Tulokset ja asetukset) **uuden kokouksen** ja voi vaihtaa
   salasanan omakseen. Edellisen kokouksen tulokset ja tarkastusaineisto otetaan talteen sitä ennen.
4. Varaa kaksi kulhoa: **tavalliset** ja **rajoitetut** koodit.

## Kokouksen alussa

5. **Ääntenlaskijat A ja B valitaan.** Heti valinnan jälkeen kumpikin avaa omalla
   puhelimellaan `#/laskija`, valitsee roolinsa (A tai B). Valinta luo avaimet samalla, ja toinen laskija näkee roolin varatuksi.
6. Kumpikin lukee ääneen kolmen sanan tunnisteensa. Puheenjohtaja painaa **Vahvista**,
   jos yhteisen näkymän sanat ovat samat. Jos eivät, **Hylkää avaimet** ja uudestaan.
7. Laskija ei saa tyhjentää selainta, käyttää yksityistä selausta eikä vaihtaa laitetta.
8. **Koodit.** Kun äänioikeutettujen määrä tiedetään (viimeistään ensimmäisen
   äänestyksen koittaessa), koodien jakaja avaa **omalla koneellaan** näkymän `#/koodit`,
   kirjautuu hallintasalasanalla, antaa tavallisten ja rajoitettujen koodien määrät ja
   painaa **Luo koodit**. Näkymää ei saa heijastaa. Laput tulostetaan ja leikataan, tai
   koodit kopioidaan tekstinä etäosallistujia varten. Koodeja voi luoda lisää milloin tahansa.
   (Sama komentoriviltä: `npm run codes -- --regular N --restricted M`.)
   Paikalla olija nostaa lapun kulhosta. Etäosallistuja saa koodin videoneuvottelun yksityisviestinä,
   ei koskaan ryhmäkeskusteluun.
9. Koodi, jolle voi tulla esteellisyys, otetaan **rajoitettujen** kulhosta. Lajia ei
   voi vaihtaa jaon jälkeen.

## Jokainen kierros (puheenjohtaja, yhteinen näkymä)

10. **Avaa kierros:** kysymys, vaihtoehdot, valintojen enimmäismäärä. Merkitse
    **rajoitetuksi**, jos kierroksella on esteellisiä (valinta näkyy vain, jos rajoitettuja koodeja on jaettu). Sisältö lukittuu heti.
11. **Kirjaa äänioikeutettujen läsnäolijoiden määrä** (paikalla ja etänä, ilman
    esteellisiä). Tee tämä joka kierroksella.
12. Kaikki äänioikeutetut hakevat lipun, myös tyhjää äänestävät. **Esteellinen ei
    hae lippua**, ei edes äänestääkseen tyhjää.
13. Vertaa: haettuja lippuja saa olla enintään kirjattu määrä. Jos näkymä varoittaa
    ylityksestä, selvitä syy ennen jatkamista.
14. **Avaa äänestys.** Lippuja ei voi enää hakea.
15. Odota, kunnes äänimäärä on pysynyt paikallaan vähintään 30 sekuntia (äänet
    lähtevät 0–20 s viiveellä) ja vastaa haettuja lippuja. **Sulje kierros.**
16. **Lukkojen avaaminen.** Äänet ovat kahden lukon takana, ja kummallakin laskijalla on
    toisen avain. Laskijat A ja B avaavat kierroksen lukkonsa eli julkaisevat kierroksen
    avaimensa: painikkeella **Avaa lukko** omalta laitteeltaan, tai juhlallisemmin
    painamalla **Näytä avainsanat** ja lukemalla kahdeksan sanaa ääneen. Puheenjohtaja kirjoittaa sanat yhteiseen näkymään; väärä
    sana hylätään heti.
17. **Laske tulos.** Tulos tulee samalla hetkellä näkyviin yhteiseen näkymään ja
    kaikkien äänestäjien omaan näkymään.
    Yhteisessä näkymässä tuloksen alla on lista kaikista lipputunnisteista ja äänistä. Näkymä näyttää vaihtoehdot äänimäärän mukaan, annetut äänet,
    tyhjät ja hylätyt. Puheenjohtaja toteaa sääntöjen mukaan, saavutettiinko vaadittu
    enemmistö. Järjestelmä ei päätä sitä.
18. **Tasatilanne** on merkitty tulokseen. Arvonta tehdään kokoustilassa, ei järjestelmässä.
19. Äänestäjä näkee oman äänensä omalta laitteeltaan ja voi etsiä lipputunnisteensa yhteisen näkymän listasta. Tarkastaja vertaa haettujen lippujen
    määrää ääniluetteloon ja äänten määrää haettuihin lippuihin.

## Yhteislaite kännykättömille (tarvittaessa)

Jos kaikilla äänioikeutetuilla ei ole omaa laitetta, kokoustilaan varataan yksi luotettu
tabletti tai läppäri näkösuojan taakse ja sille valvoja.

- Valvoja avaa osoitteen `#/yhteislaite` ja ottaa tilan käyttöön. Laite pidetään päällä,
  verkossa ja sama sivu auki koko kokouksen ajan.
- Jokainen käy laitteella **kerran, lipunhakuvaiheen aikana**: syöttää koodinsa, valitsee
  ja vahvistaa. Ruudulle tulee kolmen sanan lipputunniste, jonka voi kirjoittaa muistiin.
- Laite ei lähetä ääniä heti. Ne odottavat jonossa ja lähtevät, kun puheenjohtaja avaa
  äänestyksen. **Puheenjohtaja avaa äänestyksen vasta, kun kaikki yhteislaitetta
  tarvitsevat ovat käyneet laitteella** (lippuja ei saa enää avaamisen jälkeen).
  **Kierros suljetaan vasta, kun valvoja ilmoittaa laitteen laskurin näyttävän
  "jonossa 0"**; äänet lähtevät laitteelta noin 20 sekunnin kuluessa avaamisesta.
- Jos laite sammuu tai sivu suljetaan ennen kuin jono on lähetetty, jonossa olleet äänet
  menetetään ja kierros uusitaan.
- Laite näkee käyttäjiensä valinnat. Älä käytä yhteislaitteena kenenkään ehdokkaan tai
  asianosaisen laitetta.

## Poikkeustilanteet

| Tilanne | Toiminta |
|---|---|
| Joku ilmoittaa: "koodi on jo käytetty" | Keskeytä. Koodi on anastettu tai syötetty toisella laitteella. Jos lippu ei löydy ilmoittajan omalta laitteelta, kierros uusitaan ja hänelle annetaan uusi koodi. |
| Esteellisyys kierroksella, jota ei merkitty rajoitetuksi | Esteellinen avaa äänestysnäkymästä oman koodinsa tarkisteen. Tarkastaja hakee sen näkymästä `#/tarkastus`: tarkiste ei saa olla kierroksen käytettyjen listalla. |
| Tarkiste löytyy listalta, vaikka ei pitäisi | Kierros uusitaan. |
| Lippuja haettu enemmän kuin läsnäolijoita | Tarkista kirjattu määrä. Jos se on oikein, kierros uusitaan. |
| Äänestäjän lippu katosi (selain tyhjennetty, laite vaihtui) | Ääni menetetään tältä kierrokselta. Seuraavalla kierroksella sama koodi toimii. |
| Ääntenlaskijan laite katosi | Jos avainsanoja ei ole tallessa, avoin kierros uusitaan. Puheenjohtaja painaa **Hylkää avaimet**, ja uusi laskija luo avaimet tuleville kierroksille. |
| Äänestäjän laite ilmoittaa, ettei ääntä löydy lasketuista | Kierros uusitaan. |
| Väärien koodiyritysten laskuri kasvaa nopeasti | Joku arvailee koodeja. Ilmoita kokoukselle ja seuraa käytettyjen koodien listaa. |

Uusittu kierros ajetaan seuraavana vapaana kierroksena; suljettua kierrosta ei voi avata uudelleen.

## Kokouksen jälkeen

20. Tarkastaja toistaa tiivistevertailun ja Workerin versiotarkistuksen.
21. Koodien jakaja hävittää ylijääneet laput ja kansion `koodit/`.
22. Pöytäkirjaan: commit, sivun tiiviste, kierrosten tulokset ja lukumäärät sekä mahdolliset uusinnat.
23. Puheenjohtaja kopioi **tulokset tekstinä** pöytäkirjaan ja lataa **tarkastusaineiston (JSON)** sen liitteeksi (Hallinta → Tulokset ja asetukset).

# Sanalistan lähteet ja lisenssit

`fi-7776.txt` ja `taajuus.tsv` ovat johdannaisia kahdesta avoimesta aineistosta.
Molemmat on julkaistu lisenssillä
[Creative Commons Nimeä 4.0 Kansainvälinen (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/deed.fi),
ja johdetut tiedostot julkaistaan samalla lisenssillä.

1. **Nykysuomen sanalista.** Kotimaisten kielten keskus. Päivitetty 30.4.2024
   [viitattu 28.11.2026]. Saatavissa
   <https://kaino.kotus.fi/lataa/nykysuomensanalista2024.txt>.
   SHA-256 `bfa3d6a630fdff100d7765ee057f55f9b5b0c25045dbdfa809d3e4d1b4473cb3`.
   Käyttö: sanat, sanaluokat ja taivutustiedot ehdokkaiden valintaan.

2. **Psycholinguistic Descriptives.** Kielipankki.
   <http://urn.fi/urn:nbn:fi:lb-2018081601>, lataus
   <https://www.kielipankki.fi/download/psychlingdesc/psychlingdesc.zip>.
   SHA-256 (zip) `8065137b863778962e615bee3715b3c0e9adb317e6d1fcb0c5ef086a075f94b9`.
   Käyttö: perusmuotojen keskimääräiset suhteelliset taajuudet (`taajuus.tsv`).

Muutokset lähteisiin: sanat on suodatettu, pisteytetty ja karsittu skripteillä
`common.mjs`, `freq.mjs` ja `derive.mjs`. Estolista `blocklist.txt` on tämän
projektin oma.

Listan saa johdettua uudelleen komennolla `npm run wordlist`; tuloksen pitää olla
tavu tavulta sama kuin repossa oleva `fi-7776.txt`.

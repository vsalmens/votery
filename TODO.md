# TODO

Avoimet kysymykset ja ideat. Mitään näistä ei ole päätetty.

## Käytettävyys ja ulkoasu

- [ ] **"Näytä koodini tarkiste" pienemmäksi?** Se on äänestäjän ruudulla isona nappina
      koko ajan, vaikka sitä tarvitsee vain esteellinen. Vaihtoehto: pieni tekstilinkki.
- [ ] **Lukot yhdeksi riviksi tuloksen jälkeen?** Kokous-näkymässä "Avattu" + "Avattu"
      vievät paljon tilaa vielä laskennan jälkeen. Kutistettuna tulos ja äänilista
      nousisivat heijastuksessa ylemmäs.
- [ ] **Vaalea teema?** Sivu on aina tumma. Kirkkaassa salissa heijastettuna vaalea voisi
      näkyä paremmin. Isompi työ.

## Tekniikka

- [ ] **Huoneen osoitenimen vaihto.** Nimeä ei voi nyt vaihtaa, koska tietokanta on
      sidottu nimeen. Vaatisi tietojen siirron huoneesta toiseen.
- [ ] **Kysely pois avoimella yhteydellä (WebSocket).** Tarpeen vasta, jos kokoukset
      kasvavat niin, että Cloudflaren ilmaistilin 100 000 pyynnön päiväraja tulee vastaan.
- [ ] **Workers Builds.** Repon yhdistäminen Cloudflaren hallintapaneelissa, jotta
      Workerin live-versio näkyy rakennetuksi tietystä commitista. Tehdään käsin.

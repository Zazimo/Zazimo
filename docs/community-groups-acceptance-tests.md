# ZAZIMO – komunitné skupiny: akceptačné testy

Tento kontrolný zoznam pokrýva vytváranie skupín, členstvo a moderovanie. Stav: **testy zatiaľ nevykonané**.

## Vytvorenie skupiny
- [ ] Prihlásený Free používateľ môže vytvoriť prvú a druhú vlastnú skupinu.
- [ ] Pokus o tretiu vlastnú skupinu vo Free pláne je zamietnutý **serverom**, nie iba rozhraním.
- [ ] Premium používateľ môže vytvoriť ďalšiu skupinu podľa pravidiel tarify.
- [ ] Názov je povinný, maximálne 100 znakov; popis má najviac 1000 znakov.
- [ ] Neprihlásený používateľ nemôže vytvoriť skupinu.
- [ ] Po strate spojenia sa nezobrazí falošné potvrdenie vytvorenia.

## Členstvo
- [ ] Žiadosť o členstvo nevytvára duplicitné záznamy pri dvojitom kliknutí.
- [ ] Schválenie alebo odmietnutie môže vykonať len oprávnený správca.
- [ ] Používateľ nemôže schváliť vlastnú žiadosť bez oprávnenia.
- [ ] Po odchode zo skupiny sa odoberú oprávnenia na súkromné príspevky.
- [ ] Zablokovaný používateľ nemôže obísť blokovanie cez skupinu.

## Príspevky a fotografie
- [ ] Príspevok rešpektuje limit 2000 znakov.
- [ ] Fotografie sú obmedzené na JPEG, PNG, WebP a 5 MB aj na serveri.
- [ ] Člen bez oprávnenia nemôže publikovať do súkromnej skupiny.
- [ ] Odstránenie príspevku je dostupné autorovi alebo oprávnenému moderátorovi.

## Lokalizácia a prístupnosť
- [ ] Všetky skupinové tlačidlá, chyby a potvrdenia sa zobrazujú vo zvolenom z 19 jazykov.
- [ ] Zmena jazyka nevymaže rozpísaný príspevok.
- [ ] Stavové a chybové správy sú čitateľné čítačkou obrazovky.
- [ ] Dátum a čas používajú správnu lokalizáciu.

## Bezpečnosť
- [ ] RLS politiky Supabase izolujú súkromné členstvá a príspevky.
- [ ] API odmieta podvrhnuté owner_id, group_id a neoprávnené zmeny.
- [ ] Súradnice polohy sa nezdieľajú bez výslovného súhlasu.
- [ ] Po odhlásení sa neukazujú dáta predchádzajúceho účtu.

Tieto body sú požiadavky na overenie, nie tvrdenie o implementovaných funkciách.

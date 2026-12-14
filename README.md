# Probabilistički filteri za provjeru pripadnosti skupu

Implementacija i eksperimentalno poređenje tri probabilističke strukture podataka
u C++17: **Bloom filter**, **Cuckoo filter** i **Xor filter**.

Sve tri strukture odgovaraju na pitanje „da li je x u skupu S?“ koristeći mnogo
manje memorije od egzaktne strukture. Odgovor „ne“ je uvijek tačan (nema lažno
negativnih), a odgovor „da“ je pogrešan sa malom, kontrolisanom vjerovatnoćom ε
(lažno pozitivni).

| | Bloom | Cuckoo | Xor |
|---|---|---|---|
| Ideja | k bita u nizu od m bita | f-bitni otisci u 4-slotnim kantama, 2 moguće kante | f-bitni otisci, `fp(x) = B[h0] ^ B[h1] ^ B[h2]` |
| Memorija za ε | 1.44·log₂(1/ε) bita/ključ | ≈ (log₂(1/ε) + 3)/0.95 | 1.23·log₂(1/ε) |
| Pristupa memoriji po upitu | k (≈ 7 za 10 bita) | 2 | 3 |
| Umetanje nakon izgradnje | da | da | ne (statički) |
| Brisanje | ne | **da** | ne |

## Struktura projekta

```
include/filters/         naše implementacije (header-only)
  hash.hpp               murmur64, fast-range redukcija, SplitMix64, hash stringova
  packed_array.hpp       niz f-bitnih vrijednosti spakovanih bit do bita
  bloom_filter.hpp       Bloom filter (dvostruko heširanje, Kirsch–Mitzenmacher)
  cuckoo_filter.hpp      Cuckoo filter (b = 4, partial-key cuckoo hashing, brisanje)
  xor_filter.hpp         Xor filter (ljuštenje 3-hipergrafa, c = 1.23·n + 32)
tests/test_filters.cpp   testovi ispravnosti (192 provjere)
src/benchmark.cpp        5 eksperimenata -> results/*.csv
src/demo_words.cpp       primjena na stvarnom skupu: 370 105 engleskih riječi
src/compare_reference.cpp  poređenje sa referentnim implementacijama autora
scripts/plot_results.py  grafovi -> results/figures/*.png
scripts/export_visualizer_data.py  results/ -> visualizer/data/benchmarks.js
visualizer/              interaktivna vizualizacija (HTML/CSS/JS, bez build koraka)
third_party/             referentne implementacije (nepromijenjene, Apache-2.0)
data/words_alpha.txt     rječnik (github.com/dwyl/english-words, public domain)
results/                 CSV rezultati, logovi i grafovi sa našeg pokretanja
```

## Pokretanje

Potrebno: g++ ≥ 9 ili clang, CMake ≥ 3.16, OpenSSL (samo za referentni cuckoo),
Python 3 sa `matplotlib` i `pandas` (za grafove).

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j

./build/tests                    # testovi ispravnosti
./build/demo                     # primjer nad rječnikom riječi
./build/compare_reference        # naše vs. referentne implementacije  (~10 s)
./build/benchmark                # svi eksperimenti                    (~4 min)
./build/benchmark --quick        # isto, manji n                       (~10 s)
./build/benchmark fpr speed      # samo odabrani eksperimenti
python3 scripts/plot_results.py  # grafovi u results/figures/
```

Bez OpenSSL-a: `cmake -S . -B build -DWITH_REFERENCE=OFF`. Na Windowsu najlakše
kroz WSL ili MSYS2 (koristi se GCC/Clang proširenje `__int128`).

## Vizualizacija

`visualizer/index.html` se otvara direktno u pregledaču (dvoklik, bez servera i
bez instalacije). Četiri pogleda:

- **Bloom / Cuckoo / XOR** — umetanje, upit i brisanje (gdje je moguće) korak po
  korak: dugmad *Step*, *Auto-play*, *Reset* i klizač brzine; tastatura: → sljedeći
  korak, ← prethodni, razmak pauza. Svaki korak navodi odgovarajuću funkciju iz
  `include/filters/*.hpp`. Dugme *Find a false positive* traži riječ koja daje
  lažno pozitivan odgovor i objašnjava zašto.
- **Benchmarks** — grafovi i tabele iz `results/*.csv`.

Nakon novog pokretanja benchmark-a podatke za vizualizaciju treba osvježiti:

```bash
python3 scripts/export_visualizer_data.py   # samo standardna biblioteka
```

Modeli u `visualizer/js/` su prijevod C++ koda sa 64-bitnom aritmetikom (BigInt):
iste funkcije `hash_bytes`, `mix64`, `reduce32`/`reduce64`, isti seed-ovi i isti
SplitMix64 generator za Cuckoo izbacivanje (do 500 kickova) i Xor seed-ove. Za
iste riječi daju isto stanje kao C++ klase sa istim parametrima:
`BloomFilter(8, 8, 3)` (64 bita), `CuckooFilter<8>(32, 1.0)` (8 kanti po 4 slota)
i `XorFilter<8>::build(keys)` (32 + 1.23·n ćelija). Parametri su mali samo da bi
sve stalo na ekran; kod dugih Cuckoo lanaca crta se prvih 10 kickova, a ostatak
lanca se preskače.

## Kako je provjerena ispravnost

1. **Testovi** (`tests`): nema lažno negativnih za n od 0 do 200 000; izmjereni
   FPR je unutar 4σ od teorijskog za razne parametre; brisanje iz Cuckoo filtera
   (pola obrisano, druga polovina i dalje prisutna; nakon brisanja svega filter je
   prazan); maksimalna popunjenost Cuckoo filtera > 94%; Cuckoo `build()` za
   male skupove (n = 1..300); Xor sa duplikatima u ulazu; zauzeće Xor filtera
   1.23·f bita/ključ; neispravni parametri (NaN, ∞, ≤ 0) bacaju
   `std::invalid_argument`. Prolaze i pod AddressSanitizer-om i
   UndefinedBehaviorSanitizer-om (uključujući `float-cast-overflow`).
2. **Poređenje sa referentnim implementacijama** (`compare_reference`): isti ključevi
   i upiti propušteni kroz kod autora originalnih radova
   ([FastFilter/xor_singleheader](https://github.com/FastFilter/xor_singleheader),
   [efficient/cuckoofilter](https://github.com/efficient/cuckoofilter),
   [FastFilter/fastfilter_cpp](https://github.com/FastFilter/fastfilter_cpp)).

Rezultat poređenja (n = 985 000, 10 M upita; `results/reference_comparison.csv`):

| Filter | bita/ključ naša / ref. | FPR naša / ref. | upit van skupa naša / ref. |
|---|---|---|---|
| Bloom10 | 10.00 / 10.00 | 0.823% / 0.819% | 22.0 / 20.0 ns |
| Bloom16 | 16.00 / 16.00 | 0.0462% / 0.0462% | 23.8 / 21.5 ns |
| Cuckoo12 | 12.63 / 12.77 | 0.183% / 0.185% | 6.2 / 5.5 ns |
| Cuckoo16 | 16.84 / 17.03 | 0.0113% / 0.0116% | 8.6 / 6.7 ns |
| Xor8 | 9.84 / 9.84 | 0.389% / 0.389% | 4.7 / 4.2 ns |
| Xor16 | 19.68 / 19.68 | 0.00147% / 0.00145% | 9.0 / 8.4 ns |

Memorija i stopa grešaka se poklapaju do statističkog šuma, a brzine upita su
istog reda veličine kao kod visoko optimizovanih referentnih verzija (naše su
0–45% sporije). Izgradnja našeg Xor filtera je ~1.4× sporija od referentne, koja
ima dodatne optimizacije za bolje korištenje keša.

## Glavni rezultati (n = 1 M, Intel Xeon 2.1 GHz)

![FPR vs memorija](results/figures/fpr_vs_bits.png)

- **Xor** je najbliži teorijskoj donjoj granici (faktor 1.23); za ~10 bita/ključ ima
  2× manji FPR od Bloom-a (0.39% vs 0.82%), a za ~20 bita/ključ ~4× manji
  (1.6·10⁻⁵ vs 6.6·10⁻⁵).
- **Cuckoo** ima konstantan dodatak od ~3 bita (2b = 8 poređenja po upitu), pa je
  lošiji od Bloom-a ispod ~10 bita/ključ, a bolji iznad.
- **Bloom** je ~1.44× iznad granice; najbrži za izgradnju, ali najsporiji za upite
  (k slučajnih pristupa memoriji i nepredvidiv skok pri ranom izlasku).

![Brzina](results/figures/speed_vs_n.png)

Dok filter staje u keš (n ≤ 1 M), Xor i Cuckoo odgovaraju za 4–8 ns, Bloom za
10–24 ns. Za velike n dominiraju promašaji keša: Cuckoo (2 pristupa) postaje brži
od Xor-a (3 pristupa), a Bloom je najsporiji. Izgradnja Xor filtera je najskuplja
(ljuštenje grafa sa slučajnim pristupima), ali se radi samo jednom.

Ostali grafovi u `results/figures/`: `tradeoff.png` (memorija–tačnost–brzina),
`bloom_k.png` (optimalan broj hash funkcija k = (m/n)·ln 2),
`cuckoo_load.png` (cijena umetanja eksplodira iznad ~90% popunjenosti; filter
postaje pun pri ~96%), `xor_peeling.png` (fazni prelaz izgradnje oko c/n ≈ 1.222),
`words.png` (stvarni podaci: rječnik).

## Napomene o implementaciji

- **Cuckoo, alternativna kanta.** Original koristi `i2 = i1 XOR h(fp)`, što zahtijeva
  da broj kanti bude stepen dvojke (popunjenost tada varira 48–96%). Mi koristimo
  `i2 = (h(fp) − i1) mod m`, što je takođe involucija, a radi za bilo koje m, pa je
  filter uvijek dimenzionisan na 95%. Kanta se čita kao jedna 64-bitna riječ i sva
  4 otiska se porede odjednom (SWAR trik), bez grananja.
- **Cuckoo, „victim“ slot.** Kada umetanje ne uspije ni nakon 500 izbacivanja, zadnji
  izbačeni otisak čuva se u rezervnom slotu, pa se nijedan već umetnut ključ ne gubi.
- **Cuckoo, mali skupovi.** Kod malog broja kanti maksimalna popunjenost više varira,
  pa umetanje do 95% za n < 1000 ne uspije u ~1% slučajeva. `build()` tada ponovi
  izgradnju s drugim seed-om (kao Xor); za veliko n prvi pokušaj uvijek uspijeva.
- **Xor, duplikati.** Isti ključ dva puta daje istu hiperivicu i ljuštenje nikad ne
  uspijeva; nakon dva neuspjela pokušaja ključevi se jednom sortiraju i dedupliciraju,
  a tabela se dimenzioniše prema broju različitih ključeva.
- **Disjunktni skupovi u eksperimentima.** Ključevi u skupu su neparni, a upiti van
  skupa parni 64-bitni brojevi, pa je svaki pozitivan odgovor sigurno lažno pozitivan.

## Literatura

1. B. H. Bloom, „Space/time trade-offs in hash coding with allowable errors“,
   *Communications of the ACM* 13(7), 1970.
2. A. Kirsch, M. Mitzenmacher, „Less hashing, same performance: building a better
   Bloom filter“, *ESA* 2006.
3. A. Broder, M. Mitzenmacher, „Network applications of Bloom filters: a survey“,
   *Internet Mathematics* 1(4), 2004.
4. B. Fan, D. G. Andersen, M. Kaminsky, M. Mitzenmacher, „Cuckoo filter: practically
   better than Bloom“, *CoNEXT* 2014.
5. R. Pagh, F. F. Rodler, „Cuckoo hashing“, *Journal of Algorithms* 51(2), 2004.
6. T. M. Graf, D. Lemire, „Xor filters: faster and smaller than Bloom and cuckoo
   filters“, *ACM Journal of Experimental Algorithmics* 25, 2020.
7. T. M. Graf, D. Lemire, „Binary fuse filters: fast and smaller than xor filters“,
   *ACM Journal of Experimental Algorithmics* 27, 2022.
8. B. Chazelle, J. Kilian, R. Rubinfeld, A. Tal, „The Bloomier filter“, *SODA* 2004.
9. D. Lemire, „A fast alternative to the modulo reduction“, blog, 2016.

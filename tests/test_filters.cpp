// test_filters.cpp — testovi ispravnosti za Bloom, Cuckoo i Xor filter.
//
// Provjerava se:
//   * PackedArray i hash pomoćne funkcije,
//   * odsustvo lažno negativnih odgovora (osnovna garancija svih filtera),
//   * da izmjerena stopa lažno pozitivnih odgovora odgovara teoriji,
//   * specifičnosti: brisanje i maksimalna popunjenost (Cuckoo),
//     duplikati i determinizam (Xor), dimenzionisanje (Bloom).
#include <cmath>
#include <cstdio>
#include <limits>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <vector>

#include "filters/filters.hpp"

using namespace filters;

namespace {

int g_failures = 0;
int g_checks = 0;

#define CHECK(cond)                                                                \
    do {                                                                           \
        ++g_checks;                                                                \
        if (!(cond)) {                                                             \
            ++g_failures;                                                          \
            std::printf("  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);          \
        }                                                                          \
    } while (0)

// Skup S: neparni brojevi; upiti van skupa: parni brojevi — skupovi su
// garantovano disjunktni, pa je svaki "true" za paran broj lažno pozitivan.
std::vector<uint64_t> member_keys(size_t n, uint64_t seed) {
    SplitMix64 rng(seed);
    std::vector<uint64_t> keys(n);
    for (auto& k : keys) k = rng() | 1;
    return keys;
}
std::vector<uint64_t> non_member_keys(size_t n, uint64_t seed) {
    SplitMix64 rng(seed);
    std::vector<uint64_t> keys(n);
    for (auto& k : keys) k = rng() & ~uint64_t{1};
    return keys;
}

template <class F>
size_t count_false_negatives(const F& f, const std::vector<uint64_t>& keys) {
    size_t fn = 0;
    for (uint64_t k : keys) fn += !f.contains(k);
    return fn;
}

template <class F>
double measure_fpr(const F& f, const std::vector<uint64_t>& queries) {
    size_t fp = 0;
    for (uint64_t k : queries) fp += f.contains(k);
    return static_cast<double>(fp) / queries.size();
}

// Izmjerena stopa mora biti unutar 4 standardne devijacije binomne raspodjele
// (plus mala relativna tolerancija za aproksimacije u teorijskim formulama).
bool fpr_matches(double measured, double expected, size_t queries, double rel_tol = 0.10) {
    const double sigma = std::sqrt(expected * (1 - expected) / queries);
    return std::fabs(measured - expected) <= 4 * sigma + rel_tol * expected;
}

void run(const char* name, void (*fn)()) {
    const int before = g_failures;
    fn();
    std::printf("[%s] %s\n", g_failures == before ? " OK " : "FAIL", name);
}

// ---------------------------------------------------------------------------

template <unsigned B>
void packed_roundtrip() {
    const size_t n = 10'000;
    PackedArray<B> a(n);
    std::vector<uint32_t> ref(n);
    SplitMix64 rng(B);
    for (size_t i = 0; i < n; ++i) {
        ref[i] = static_cast<uint32_t>(rng()) & PackedArray<B>::kMask;
        a.set(i, ref[i]);
    }
    // prepisivanje nasumičnih pozicija ne smije pokvariti susjede
    for (int r = 0; r < 5000; ++r) {
        const size_t i = rng() % n;
        ref[i] = static_cast<uint32_t>(rng()) & PackedArray<B>::kMask;
        a.set(i, ref[i]);
    }
    bool ok = true;
    for (size_t i = 0; i < n; ++i) ok &= (a.get(i) == ref[i]);
    CHECK(ok);
    CHECK(a.size_in_bytes() == (n * B + 7) / 8);
}

void test_packed_array() {
    packed_roundtrip<3>();
    packed_roundtrip<7>();
    packed_roundtrip<8>();
    packed_roundtrip<12>();
    packed_roundtrip<13>();
    packed_roundtrip<16>();
    packed_roundtrip<32>();
}

void test_hash_helpers() {
    SplitMix64 rng(1);
    bool in_range = true;
    for (int i = 0; i < 100'000; ++i) {
        const uint32_t n = static_cast<uint32_t>(rng() % 1000 + 1);
        in_range &= reduce32(static_cast<uint32_t>(rng()), n) < n;
    }
    CHECK(in_range);
    CHECK(hash_bytes("bloom") != hash_bytes("cuckoo"));
    CHECK(hash_bytes("") != hash_bytes(std::string(1, '\0')));
    // rotacija za 0 (i 64) bita mora vratiti isti broj, bez nedefinisanog pomaka za 64
    const uint64_t x = 0x8000000000000001ULL;
    CHECK(rotl64(x, 0) == x);
    CHECK(rotl64(x, 1) == 0x3);
    CHECK(rotl64(x, 64) == x);
}

// Neispravni parametri (uključujući NaN i beskonačno) moraju baciti
// std::invalid_argument, a ne izazvati nedefinisanu konverziju double -> cijeli broj.
template <class Fn>
bool throws_invalid_argument(Fn fn) {
    try {
        fn();
    } catch (const std::invalid_argument&) {
        return true;
    } catch (...) {
        return false;
    }
    return false;
}

void test_invalid_parameters() {
    const double nan = std::numeric_limits<double>::quiet_NaN();
    const double inf = std::numeric_limits<double>::infinity();
    CHECK(throws_invalid_argument([&] { BloomFilter f(100, nan); }));
    CHECK(throws_invalid_argument([&] { BloomFilter f(100, inf); }));
    CHECK(throws_invalid_argument([&] { BloomFilter f(100, -1.0); }));
    CHECK(throws_invalid_argument([&] { BloomFilter::with_fpr(100, nan); }));
    CHECK(throws_invalid_argument([&] { BloomFilter::with_fpr(100, 0.0); }));
    CHECK(throws_invalid_argument([&] { BloomFilter::with_fpr(100, 1.0); }));
    CHECK(throws_invalid_argument([&] { CuckooFilter<12> f(100, nan); }));
    CHECK(throws_invalid_argument([&] { CuckooFilter<12> f(100, 0.0); }));
    CHECK(throws_invalid_argument([&] { CuckooFilter<12> f(100, 1.5); }));
    const auto keys = member_keys(1'000, 19);
    for (double factor : {nan, inf, -1.0, 0.0}) {
        XorFilter<8>::BuildOptions o;
        o.capacity_factor = factor;
        CHECK(throws_invalid_argument([&] { XorFilter<8>::try_build(keys, o); }));
    }
}

// --- Bloom -----------------------------------------------------------------

void test_bloom_no_false_negatives() {
    for (size_t n : {1, 10, 1'000, 200'000}) {
        auto keys = member_keys(n, 42 + n);
        auto f = BloomFilter::build(keys, 10);
        CHECK(count_false_negatives(f, keys) == 0);
    }
}

void test_bloom_fpr() {
    const size_t n = 200'000, q = 2'000'000;
    auto keys = member_keys(n, 7);
    auto queries = non_member_keys(q, 8);
    for (double bpk : {4.0, 8.0, 10.0, 16.0}) {
        auto f = BloomFilter::build(keys, bpk);
        const double fpr = measure_fpr(f, queries);
        CHECK(fpr_matches(fpr, f.theoretical_fpr(n), q));
    }
}

void test_bloom_sizing() {
    CHECK(BloomFilter::optimal_k(10) == 7);
    CHECK(BloomFilter::optimal_k(1) == 1);
    // with_fpr(1%) treba ~9.59 bita po ključu i k = 7
    auto f = BloomFilter::with_fpr(100'000, 0.01);
    CHECK(std::fabs(static_cast<double>(f.num_bits()) / 100'000 - 9.585) < 0.01);
    CHECK(f.num_hashes() == 7);
    auto keys = member_keys(100'000, 3);
    for (uint64_t k : keys) f.insert(k);
    // očekivani udio jedinica je 1 - e^{-kn/m} (≈ 0.5 kada je k tačno optimalan)
    const double expected_fill = 1 - std::exp(-7.0 * 100'000 / f.num_bits());
    CHECK(std::fabs(f.fill_ratio() - expected_fill) < 0.005);
    CHECK(std::fabs(measure_fpr(f, non_member_keys(1'000'000, 4)) - 0.01) < 0.002);
}

// --- Cuckoo ----------------------------------------------------------------

template <unsigned F>
void cuckoo_basic() {
    for (size_t n : {1, 10, 1'000, 200'000}) {
        auto keys = member_keys(n, 100 + n);
        auto f = CuckooFilter<F>::build(keys);
        CHECK(count_false_negatives(f, keys) == 0);
        CHECK(f.count() == n);
    }
    const size_t n = 200'000, q = 2'000'000;
    auto f = CuckooFilter<F>::build(member_keys(n, 9));
    const double fpr = measure_fpr(f, non_member_keys(q, 10));
    CHECK(fpr_matches(fpr, f.theoretical_fpr(), q));
}

void test_cuckoo_no_fn_and_fpr() {
    cuckoo_basic<5>();   // neparne širine: kanta ne počinje na granici bajta
    cuckoo_basic<8>();
    cuckoo_basic<12>();
    cuckoo_basic<13>();
    cuckoo_basic<16>();
    cuckoo_basic<20>();  // > 16 bita: provjera slot po slot
}

void test_cuckoo_delete() {
    const size_t n = 100'000;
    auto keys = member_keys(n, 11);
    auto f = CuckooFilter<12>::build(keys);

    // obriši prvu polovinu: druga polovina mora ostati (nema lažno negativnih)
    size_t erased = 0;
    for (size_t i = 0; i < n / 2; ++i) erased += f.erase(keys[i]);
    CHECK(erased == n / 2);
    CHECK(f.count() == n - n / 2);
    std::vector<uint64_t> second(keys.begin() + n / 2, keys.end());
    CHECK(count_false_negatives(f, second) == 0);

    // obrisani ključevi su (osim lažno pozitivnih) nestali
    std::vector<uint64_t> first(keys.begin(), keys.begin() + n / 2);
    CHECK(measure_fpr(f, first) < 3 * f.theoretical_fpr() + 0.001);

    // obriši i ostatak: filter je prazan i odgovara "ne" na sve
    for (uint64_t k : second) f.erase(k);
    CHECK(f.count() == 0);
    CHECK(measure_fpr(f, keys) == 0.0);
}

void test_cuckoo_multiset() {
    CuckooFilter<16> f(100);
    CHECK(f.insert(12345));
    CHECK(f.insert(12345));  // isti ključ dvaput
    CHECK(f.erase(12345));
    CHECK(f.contains(12345));  // jedna kopija je ostala
    CHECK(f.erase(12345));
    CHECK(!f.contains(12345));
    CHECK(!f.erase(12345));
}

void test_cuckoo_max_load() {
    // umećemo dok filter ne postane pun: za b = 4 očekuje se ~95-98% popunjenosti
    CuckooFilter<12> f(1'000'000, 1.0);
    SplitMix64 rng(12);
    std::vector<uint64_t> inserted;
    while (true) {
        const uint64_t k = rng();
        if (!f.insert(k)) break;
        inserted.push_back(k);
    }
    std::printf("       maksimalna popunjenost Cuckoo(b=4): %.2f%%\n", 100 * f.load_factor());
    CHECK(f.load_factor() > 0.94);
    CHECK(count_false_negatives(f, inserted) == 0);  // ni "victim" se ne gubi
}

void test_cuckoo_small_sets() {
    // Kod malog broja kanti maksimalna popunjenost jako varira, pa umetanje
    // do 95% povremeno ne uspije (~1% za n < 1000). build() to mora sakriti.
    size_t failed_builds = 0, false_negatives = 0;
    for (size_t n = 1; n <= 300; ++n) {
        for (uint64_t s = 0; s < 20; ++s) {
            const auto keys = member_keys(n, 7919 * n + s);
            try {
                const auto f = CuckooFilter<12>::build(keys);
                false_negatives += count_false_negatives(f, keys);
            } catch (const std::exception&) {
                ++failed_builds;
            }
        }
    }
    CHECK(failed_builds == 0);
    CHECK(false_negatives == 0);
}

// --- Xor -------------------------------------------------------------------

template <unsigned F>
void xor_basic() {
    for (size_t n : {0, 1, 10, 1'000, 200'000}) {
        auto keys = member_keys(n, 200 + n);
        auto f = XorFilter<F>::build(keys);
        CHECK(count_false_negatives(f, keys) == 0);
        CHECK(f.count() == n);
    }
    const size_t n = 200'000, q = 2'000'000;
    auto f = XorFilter<F>::build(member_keys(n, 13));
    const double fpr = measure_fpr(f, non_member_keys(q, 14));
    CHECK(fpr_matches(fpr, f.theoretical_fpr(), q));
    // zauzeće: ~1.23 * f bita po ključu
    CHECK(std::fabs(8.0 * f.size_in_bytes() / n - 1.23 * F) < 0.01 * F);
}

void test_xor_no_fn_and_fpr() {
    xor_basic<5>();
    xor_basic<8>();
    xor_basic<12>();
    xor_basic<16>();
}

void test_xor_duplicates() {
    auto keys = member_keys(50'000, 15);
    auto with_dups = keys;
    with_dups.insert(with_dups.end(), keys.begin(), keys.begin() + 10'000);
    auto f = XorFilter<8>::build(with_dups);
    CHECK(count_false_negatives(f, keys) == 0);
    CHECK(f.count() == keys.size());
    // memorija se računa prema broju RAZLIČITIH ključeva: ~1.23 · 8 bita po ključu
    CHECK(std::fabs(8.0 * f.size_in_bytes() / keys.size() - 1.23 * 8) < 0.1);
}

void test_xor_requires_build() {
    // Filter bez tabele (default konstruktor) bi pri upitu čitao van niza.
    CHECK(!std::is_default_constructible<XorFilter<8>>::value);
}

void test_xor_deterministic() {
    auto keys = member_keys(10'000, 16);
    auto a = XorFilter<8>::build(keys, 99);
    auto b = XorFilter<8>::build(keys, 99);
    auto q = non_member_keys(100'000, 17);
    bool same = true;
    for (uint64_t k : q) same &= (a.contains(k) == b.contains(k));
    CHECK(same);
}

void test_strings() {
    std::vector<std::string> words = {"bloom", "cuckoo", "xor", "filter", "hash", "set", "membership"};
    std::vector<uint64_t> keys;
    for (const auto& w : words) keys.push_back(hash_bytes(w));
    auto bloom = BloomFilter::build(keys, 16);
    auto cuckoo = CuckooFilter<16>::build(keys);
    auto xr = XorFilter<16>::build(keys);
    for (uint64_t k : keys) {
        CHECK(bloom.contains(k));
        CHECK(cuckoo.contains(k));
        CHECK(xr.contains(k));
    }
}

}  // namespace

int main() {
    std::printf("Testovi probabilističkih filtera\n");
    run("PackedArray: upis/čitanje za razne širine", test_packed_array);
    run("hash pomoćne funkcije", test_hash_helpers);
    run("neispravni parametri bacaju invalid_argument", test_invalid_parameters);
    run("Bloom: nema lažno negativnih", test_bloom_no_false_negatives);
    run("Bloom: FPR odgovara teoriji", test_bloom_fpr);
    run("Bloom: dimenzionisanje i optimalan k", test_bloom_sizing);
    run("Cuckoo: nema lažno negativnih, FPR odgovara teoriji", test_cuckoo_no_fn_and_fpr);
    run("Cuckoo: brisanje", test_cuckoo_delete);
    run("Cuckoo: višestruko umetanje istog ključa", test_cuckoo_multiset);
    run("Cuckoo: maksimalna popunjenost", test_cuckoo_max_load);
    run("Cuckoo: build() uspijeva i za male skupove", test_cuckoo_small_sets);
    run("Xor: nema lažno negativnih, FPR i memorija odgovaraju teoriji", test_xor_no_fn_and_fpr);
    run("Xor: duplikati u ulazu", test_xor_duplicates);
    run("Xor: filter se pravi samo kroz build()", test_xor_requires_build);
    run("Xor: determinizam za isti seed", test_xor_deterministic);
    run("svi filteri nad stringovima", test_strings);
    std::printf("\n%d provjera, %d neuspješnih\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}

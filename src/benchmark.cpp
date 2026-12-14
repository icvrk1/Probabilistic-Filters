// benchmark.cpp — eksperimentalno poređenje Bloom, Cuckoo i Xor filtera.
//
// Upotreba:  ./benchmark [eksperiment ...] [--out DIR] [--quick]
// Eksperimenti (podrazumijevano svi):
//   fpr          stopa lažno pozitivnih vs. memorija (bita po ključu)
//   speed        vrijeme izgradnje i upita u zavisnosti od broja ključeva n
//   bloom_k      uticaj broja hash funkcija k na Bloom filter
//   cuckoo_load  cijena umetanja u Cuckoo filter u zavisnosti od popunjenosti
//   xor_peeling  vjerovatnoća uspjeha izgradnje Xor filtera vs. c/n
// Rezultati se upisuju kao CSV u DIR (podrazumijevano ./results).
#include <cmath>
#include <cstdio>
#include <cstring>
#include <set>
#include <string>
#include <utility>
#include <vector>

#include "common.hpp"
#include "filters/filters.hpp"

using namespace filters;
using namespace bench;

namespace {

bool g_quick = false;  // manji n i manje ponavljanja (za brzu provjeru)

// --- 1. FPR vs. bita po ključu ---------------------------------------------

template <class F>
void fpr_row(Csv& csv, const char* family, int param, const F& f, size_t n,
             const std::vector<uint64_t>& negatives, double theory) {
    const double bpk = 8.0 * f.size_in_bytes() / n;
    const double fpr = static_cast<double>(count_hits(f, negatives)) / negatives.size();
    csv.row(f.name(), family, param, n, bpk, fpr, theory);
    std::printf("  %-12s bpk=%6.2f  fpr=%.3e  (teorija %.3e)\n", f.name().c_str(), bpk, fpr, theory);
}

template <unsigned Bits>
void fpr_cuckoo(Csv& csv, const std::vector<uint64_t>& keys, const std::vector<uint64_t>& neg) {
    const auto f = CuckooFilter<Bits>::build(keys);
    fpr_row(csv, "Cuckoo", Bits, f, keys.size(), neg, f.theoretical_fpr());
}

template <unsigned Bits>
void fpr_xor(Csv& csv, const std::vector<uint64_t>& keys, const std::vector<uint64_t>& neg) {
    const auto f = XorFilter<Bits>::build(keys);
    fpr_row(csv, "Xor", Bits, f, keys.size(), neg, f.theoretical_fpr());
}

// Instancira eksperiment za svaku širinu otiska iz liste (u vrijeme kompajliranja).
template <unsigned... Bits>
void fpr_cuckoo_xor(Csv& csv, const std::vector<uint64_t>& keys, const std::vector<uint64_t>& neg,
                    std::integer_sequence<unsigned, Bits...>) {
    (fpr_cuckoo<Bits>(csv, keys, neg), ...);
    (fpr_xor<Bits>(csv, keys, neg), ...);
}

void experiment_fpr(const std::string& dir) {
    const size_t n = g_quick ? 100'000 : 1'000'000;
    const size_t q = g_quick ? 2'000'000 : 20'000'000;
    std::printf("\n[fpr] n=%zu, upita van skupa=%zu\n", n, q);
    Csv csv(dir + "/fpr_vs_bits.csv", "filter,family,param,n,bits_per_key,fpr,fpr_theory");
    const auto keys = member_keys(n, 1);
    const auto neg = non_member_keys(q, 2);

    for (int bpk = 2; bpk <= 24; bpk += 2) {
        auto f = BloomFilter::build(keys, bpk);
        fpr_row(csv, "Bloom", bpk, f, n, neg, f.theoretical_fpr(n));
    }
    fpr_cuckoo_xor(csv, keys, neg, std::integer_sequence<unsigned, 4, 6, 8, 10, 12, 14, 16>{});
}

// --- 2. Brzina u zavisnosti od n -------------------------------------------

template <class Build>
void speed_case(Csv& csv, const std::string& label, const char* family, const std::vector<uint64_t>& keys,
                const std::vector<uint64_t>& pos, const std::vector<uint64_t>& neg, int reps, Build build) {
    std::vector<double> t_build, t_pos, t_neg;
    double bpk = 0, fpr = 0;
    for (int r = 0; r < reps; ++r) {
        double t0 = now_ns();
        auto f = build(keys);
        double t1 = now_ns();
        t_build.push_back((t1 - t0) / keys.size());

        t0 = now_ns();
        const size_t hits_pos = count_hits(f, pos);
        t1 = now_ns();
        t_pos.push_back((t1 - t0) / pos.size());
        do_not_optimize(hits_pos);
        if (hits_pos != pos.size()) std::printf("  GREŠKA: %s ima lažno negativne!\n", label.c_str());

        t0 = now_ns();
        const size_t hits_neg = count_hits(f, neg);
        t1 = now_ns();
        t_neg.push_back((t1 - t0) / neg.size());
        do_not_optimize(hits_neg);

        bpk = 8.0 * f.size_in_bytes() / keys.size();
        fpr = static_cast<double>(hits_neg) / neg.size();
    }
    const double b = median(t_build), p = median(t_pos), ng = median(t_neg);
    csv.row(label, family, keys.size(), bpk, fpr, b, p, ng);
    std::printf("  %-10s n=%-9zu bpk=%5.2f fpr=%.2e  izgradnja %6.1f ns/ključ  upit+ %5.1f ns  upit- %5.1f ns\n",
                label.c_str(), keys.size(), bpk, fpr, b, p, ng);
}

void experiment_speed(const std::string& dir) {
    std::printf("\n[speed]\n");
    Csv csv(dir + "/speed_vs_n.csv", "filter,family,n,bits_per_key,fpr,build_ns_per_key,query_pos_ns,query_neg_ns");
    std::vector<size_t> sizes = g_quick ? std::vector<size_t>{10'000, 100'000, 1'000'000}
                                        : std::vector<size_t>{10'000, 100'000, 1'000'000, 10'000'000, 30'000'000};
    for (size_t n : sizes) {
        const auto keys = member_keys(n, 3 + n);
        const size_t q = std::min<size_t>(std::max<size_t>(n, 2'000'000), 10'000'000);
        const auto pos = shuffled_sample(keys, q, 4 + n);
        const auto neg = non_member_keys(q, 5 + n);
        const int reps = (g_quick || n >= 10'000'000) ? 3 : 5;

        speed_case(csv, "Bloom10", "Bloom", keys, pos, neg, reps, [](auto& k) { return BloomFilter::build(k, 10); });
        speed_case(csv, "Bloom16", "Bloom", keys, pos, neg, reps, [](auto& k) { return BloomFilter::build(k, 16); });
        speed_case(csv, "Cuckoo8", "Cuckoo", keys, pos, neg, reps, [](auto& k) { return CuckooFilter<8>::build(k); });
        speed_case(csv, "Cuckoo12", "Cuckoo", keys, pos, neg, reps, [](auto& k) { return CuckooFilter<12>::build(k); });
        speed_case(csv, "Cuckoo16", "Cuckoo", keys, pos, neg, reps, [](auto& k) { return CuckooFilter<16>::build(k); });
        speed_case(csv, "Xor8", "Xor", keys, pos, neg, reps, [](auto& k) { return XorFilter<8>::build(k); });
        speed_case(csv, "Xor16", "Xor", keys, pos, neg, reps, [](auto& k) { return XorFilter<16>::build(k); });
    }
}

// --- 3. Bloom: uticaj k -----------------------------------------------------

void experiment_bloom_k(const std::string& dir) {
    const size_t n = g_quick ? 100'000 : 1'000'000;
    const size_t q = g_quick ? 2'000'000 : 10'000'000;
    std::printf("\n[bloom_k] n=%zu\n", n);
    Csv csv(dir + "/bloom_k.csv", "bits_per_key,k,fpr,fpr_theory,query_neg_ns,query_pos_ns");
    const auto keys = member_keys(n, 6);
    const auto neg = non_member_keys(q, 7);
    const auto pos = shuffled_sample(keys, q, 8);
    for (double bpk : {8.0, 12.0, 16.0}) {
        for (unsigned k = 1; k <= 16; ++k) {
            BloomFilter f(n, bpk, k);
            for (uint64_t key : keys) f.insert(key);
            double t0 = now_ns();
            const size_t hn = count_hits(f, neg);
            double t1 = now_ns();
            const size_t hp = count_hits(f, pos);
            double t2 = now_ns();
            do_not_optimize(hn + hp);
            const double fpr = static_cast<double>(hn) / q;
            csv.row(bpk, k, fpr, f.theoretical_fpr(n), (t1 - t0) / q, (t2 - t1) / q);
        }
        std::printf("  bpk=%.0f: optimalno k = %u\n", bpk, BloomFilter::optimal_k(bpk));
    }
}

// --- 4. Cuckoo: cijena umetanja vs. popunjenost -----------------------------

void experiment_cuckoo_load(const std::string& dir) {
    const size_t capacity_keys = g_quick ? 200'000 : 2'000'000;
    std::printf("\n[cuckoo_load] kapacitet=%zu slotova\n", capacity_keys);
    Csv csv(dir + "/cuckoo_load.csv", "load_pct,ns_per_insert,kicks_per_insert");
    CuckooFilter<12> f(capacity_keys, 1.0);
    SplitMix64 rng(9);
    const size_t step = f.capacity() / 100;  // jedan procenat popunjenosti
    for (int pct = 1; pct <= 100; ++pct) {
        const uint64_t kicks_before = f.total_kicks();
        size_t done = 0;
        bool full = false;
        const double t0 = now_ns();
        for (; done < step; ++done) {
            if (!f.insert(rng())) {
                full = true;
                break;
            }
        }
        const double t1 = now_ns();
        if (done > 0)
            csv.row(pct, (t1 - t0) / done, static_cast<double>(f.total_kicks() - kicks_before) / done);
        if (full || f.is_full()) {
            std::printf("  filter pun pri popunjenosti %.2f%%\n", 100 * f.load_factor());
            break;
        }
    }
}

// --- 5. Xor: prag uspješnosti ljuštenja ------------------------------------

void experiment_xor_peeling(const std::string& dir) {
    std::printf("\n[xor_peeling]\n");
    Csv csv(dir + "/xor_peeling.csv", "n,capacity_factor,success_rate");
    for (size_t n : {10'000, 100'000, 1'000'000}) {
        if (g_quick && n > 100'000) break;
        const auto keys = member_keys(n, 10 + n);
        const int trials = g_quick ? 20 : (n >= 1'000'000 ? 40 : 100);
        for (int c = 110; c <= 130; ++c) {
            XorFilter<8>::BuildOptions o;
            o.capacity_factor = c / 100.0;
            o.max_attempts = 1;  // mjerimo uspjeh JEDNOG pokušaja
            int ok = 0;
            for (int t = 0; t < trials; ++t) {
                o.seed = 1000 * t + c;
                ok += XorFilter<8>::try_build(keys, o).has_value();
            }
            csv.row(n, o.capacity_factor, static_cast<double>(ok) / trials);
        }
        std::printf("  n=%zu gotovo (%d pokušaja po tački)\n", n, trials);
    }
}

}  // namespace

int main(int argc, char** argv) {
    std::string dir = "results";
    std::set<std::string> chosen;
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--out") && i + 1 < argc) dir = argv[++i];
        else if (!std::strcmp(argv[i], "--quick")) g_quick = true;
        else chosen.insert(argv[i]);
    }
    auto want = [&](const char* name) { return chosen.empty() || chosen.count(name); };

    std::printf("Benchmark probabilističkih filtera%s -> %s/\n", g_quick ? " (brzi režim)" : "", dir.c_str());
    if (want("fpr")) experiment_fpr(dir);
    if (want("bloom_k")) experiment_bloom_k(dir);
    if (want("cuckoo_load")) experiment_cuckoo_load(dir);
    if (want("xor_peeling")) experiment_xor_peeling(dir);
    if (want("speed")) experiment_speed(dir);
    return 0;
}

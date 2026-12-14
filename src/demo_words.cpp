// demo_words.cpp — primjena filtera na stvarnom skupu podataka:
// rječnik od ~370 000 engleskih riječi (github.com/dwyl/english-words).
//
// Scenario (npr. provjera pravopisa ili "da li je korisničko ime zauzeto"):
// polovina riječi čini skup S, druga polovina su upiti van skupa. Mjeri se
// memorija, lažno negativni (mora biti 0) i stopa lažno pozitivnih odgovora
// na stvarnim stringovima, te se porede sa egzaktnom strukturom
// (std::unordered_set<std::string>).
//
// Upotreba: ./demo [putanja/do/words_alpha.txt] [--out DIR]
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <unordered_set>
#include <vector>

#include "common.hpp"
#include "filters/filters.hpp"

using namespace filters;

namespace {

std::vector<std::string> load_words(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("ne mogu otvoriti " + path);
    std::vector<std::string> words;
    std::string line;
    while (std::getline(in, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (!line.empty()) words.push_back(line);
    }
    std::sort(words.begin(), words.end());
    words.erase(std::unique(words.begin(), words.end()), words.end());
    return words;
}

// Približna memorija std::unordered_set<std::string>: čvor (pokazivač + hash +
// std::string od 32 B) + bucket pokazivač + tekst duži od SSO bafera (15 znakova).
size_t estimate_unordered_set_bytes(const std::unordered_set<std::string>& set) {
    size_t bytes = set.bucket_count() * sizeof(void*);
    for (const auto& s : set) bytes += sizeof(void*) + sizeof(size_t) + sizeof(std::string) + (s.size() > 15 ? s.size() + 1 : 0);
    return bytes;
}

struct Row {
    std::string name;
    size_t bytes;
    size_t false_negatives;
    size_t false_positives;
    std::vector<std::string> fp_examples;
};

template <class F>
Row evaluate(const std::string& label, const F& f, const std::vector<std::string>& members,
             const std::vector<std::string>& others) {
    Row r{label, f.size_in_bytes(), 0, 0, {}};
    for (const auto& w : members) r.false_negatives += !f.contains(hash_bytes(w));
    for (const auto& w : others) {
        if (f.contains(hash_bytes(w))) {
            ++r.false_positives;
            if (r.fp_examples.size() < 5) r.fp_examples.push_back(w);
        }
    }
    return r;
}

}  // namespace

int main(int argc, char** argv) {
    std::string path = "data/words_alpha.txt", dir = "results";
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--out") && i + 1 < argc) dir = argv[++i];
        else path = argv[i];
    }

    auto words = load_words(path);
    // Deterministično miješanje (Fisher–Yates) i podjela na pola.
    SplitMix64 rng(2024);
    for (size_t i = words.size() - 1; i > 0; --i) std::swap(words[i], words[rng() % (i + 1)]);
    const std::vector<std::string> members(words.begin(), words.begin() + words.size() / 2);
    const std::vector<std::string> others(words.begin() + words.size() / 2, words.end());

    std::vector<uint64_t> keys;
    keys.reserve(members.size());
    size_t text_bytes = 0;
    for (const auto& w : members) {
        keys.push_back(hash_bytes(w));
        text_bytes += w.size();
    }
    const std::unordered_set<std::string> exact(members.begin(), members.end());

    std::printf("Rječnik: %zu riječi -> skup S = %zu riječi, %zu upita van skupa\n", words.size(),
                members.size(), others.size());
    std::printf("Egzaktno: sirovi tekst %.1f KB, std::unordered_set ≈ %.1f KB\n\n", text_bytes / 1024.0,
                estimate_unordered_set_bytes(exact) / 1024.0);

    std::vector<Row> rows;
    rows.push_back(evaluate("Bloom10", BloomFilter::build(keys, 10), members, others));
    rows.push_back(evaluate("Bloom16", BloomFilter::build(keys, 16), members, others));
    rows.push_back(evaluate("Cuckoo8", CuckooFilter<8>::build(keys), members, others));
    rows.push_back(evaluate("Cuckoo12", CuckooFilter<12>::build(keys), members, others));
    rows.push_back(evaluate("Cuckoo16", CuckooFilter<16>::build(keys), members, others));
    rows.push_back(evaluate("Xor8", XorFilter<8>::build(keys), members, others));
    rows.push_back(evaluate("Xor16", XorFilter<16>::build(keys), members, others));

    bench::Csv csv(dir + "/words.csv", "filter,set_size,queries,bytes,bits_per_key,false_negatives,false_positives,fpr");
    std::printf("%-9s %10s %9s %8s %8s %10s   primjeri lažno pozitivnih\n", "filter", "memorija", "bit/ključ",
                "lažno-", "lažno+", "FPR");
    for (const auto& r : rows) {
        const double bpk = 8.0 * r.bytes / members.size();
        const double fpr = static_cast<double>(r.false_positives) / others.size();
        csv.row(r.name, members.size(), others.size(), r.bytes, bpk, r.false_negatives, r.false_positives, fpr);
        std::string ex;
        for (const auto& w : r.fp_examples) ex += (ex.empty() ? "" : ", ") + w;
        std::printf("%-9s %7.1f KB %9.2f %8zu %8zu %9.4f%%   %s\n", r.name.c_str(), r.bytes / 1024.0, bpk,
                    r.false_negatives, r.false_positives, 100 * fpr, ex.c_str());
    }

    // Nekoliko pojedinačnih upita.
    const auto xor8 = XorFilter<8>::build(keys);
    auto cuckoo = CuckooFilter<12>::build(keys);
    std::printf("\nPojedinačni upiti (Xor8 / Cuckoo12 / tačan odgovor):\n");
    std::vector<std::string> probes = {members[0], members[1], others[0], others[1], "qwertyuiop", "probabilistic"};
    for (const auto& w : probes) {
        const uint64_t k = hash_bytes(w);
        std::printf("  %-16s %-5s %-5s %s\n", w.c_str(), xor8.contains(k) ? "da" : "ne", cuckoo.contains(k) ? "da" : "ne",
                    exact.count(w) ? "da" : "ne");
    }

    // Cuckoo filter podržava brisanje; Bloom i Xor ne.
    std::printf("\nBrisanje iz Cuckoo12: \"%s\" prije=%s", members[0].c_str(), cuckoo.contains(keys[0]) ? "da" : "ne");
    cuckoo.erase(keys[0]);
    std::printf(", poslije=%s\n", cuckoo.contains(keys[0]) ? "da" : "ne");
    return 0;
}

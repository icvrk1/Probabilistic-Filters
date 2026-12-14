// compare_reference.cpp — provjera naših implementacija poređenjem sa
// referentnim implementacijama autora originalnih radova:
//   * Bloom:  FastFilter/fastfilter_cpp  (Graf, Lemire — benchmark iz rada o Xor filteru)
//   * Cuckoo: efficient/cuckoofilter     (Fan, Andersen, Kaminsky, Mitzenmacher)
//   * Xor:    FastFilter/xor_singleheader (Graf, Lemire) — uključuje i noviji
//             Binary Fuse filter (2022) kao ilustraciju stanja tehnike.
//
// Za iste ključeve i iste upite mjere se: lažno negativni (mora 0), stopa
// lažno pozitivnih, bita po ključu i brzina. Ako je naša implementacija
// ispravna, FPR i memorija moraju se poklapati sa referentnom (do statističkog
// šuma), a brzine biti istog reda veličine.
//
// Upotreba: ./compare_reference [--out DIR]

// Referentne implementacije (third_party/, nepromijenjene).
#include "bloom.h"
#include "cuckoofilter.h"
#include "xorfilter.h"
#include "binaryfusefilter.h"

#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "common.hpp"
#include "filters/filters.hpp"

namespace {

// --- Adapteri: referentne biblioteke sa interfejsom contains()/size_in_bytes() ---

template <size_t BITS>
struct RefBloom {
    using Impl = bloomfilter::BloomFilter<uint64_t, BITS, false, hashing::SimpleMixSplit>;
    std::unique_ptr<Impl> f;
    explicit RefBloom(const std::vector<uint64_t>& keys) : f(new Impl(keys.size())) {
        for (uint64_t k : keys) f->Add(k);
    }
    bool contains(uint64_t k) const { return f->Contain(k) == bloomfilter::Ok; }
    size_t size_in_bytes() const { return f->SizeInBytes(); }
};

template <size_t BITS>
struct RefCuckoo {
    using Impl = cuckoofilter::CuckooFilter<uint64_t, BITS>;
    std::unique_ptr<Impl> f;
    explicit RefCuckoo(const std::vector<uint64_t>& keys) : f(new Impl(keys.size())) {
        for (uint64_t k : keys)
            if (f->Add(k) != cuckoofilter::Ok) throw std::runtime_error("referentni cuckoo je pun");
    }
    bool contains(uint64_t k) const { return f->Contain(k) == cuckoofilter::Ok; }
    size_t size_in_bytes() const { return f->SizeInBytes(); }
};

struct RefXor8 {
    xor8_t f{};
    explicit RefXor8(std::vector<uint64_t> keys) {
        xor8_allocate(static_cast<uint32_t>(keys.size()), &f);
        if (!xor8_populate(keys.data(), static_cast<uint32_t>(keys.size()), &f)) throw std::runtime_error("xor8");
    }
    ~RefXor8() { xor8_free(&f); }
    RefXor8(const RefXor8&) = delete;
    bool contains(uint64_t k) const { return xor8_contain(k, &f); }
    size_t size_in_bytes() const { return 3 * f.blockLength; }  // samo niz otisaka, kao kod nas
};

struct RefXor16 {
    xor16_t f{};
    explicit RefXor16(std::vector<uint64_t> keys) {
        xor16_allocate(static_cast<uint32_t>(keys.size()), &f);
        if (!xor16_populate(keys.data(), static_cast<uint32_t>(keys.size()), &f)) throw std::runtime_error("xor16");
    }
    ~RefXor16() { xor16_free(&f); }
    RefXor16(const RefXor16&) = delete;
    bool contains(uint64_t k) const { return xor16_contain(k, &f); }
    size_t size_in_bytes() const { return 3 * f.blockLength * 2; }
};

struct RefBinaryFuse8 {
    binary_fuse8_t f{};
    explicit RefBinaryFuse8(std::vector<uint64_t> keys) {
        binary_fuse8_allocate(static_cast<uint32_t>(keys.size()), &f);
        if (!binary_fuse8_populate(keys.data(), static_cast<uint32_t>(keys.size()), &f))
            throw std::runtime_error("binary fuse");
    }
    ~RefBinaryFuse8() { binary_fuse8_free(&f); }
    RefBinaryFuse8(const RefBinaryFuse8&) = delete;
    bool contains(uint64_t k) const { return binary_fuse8_contain(k, &f); }
    size_t size_in_bytes() const { return f.ArrayLength; }
};

// --- Mjerenje -----------------------------------------------------------------

struct Data {
    std::vector<uint64_t> keys, pos, neg;
};

template <class Make>
void measure(bench::Csv& csv, const char* pair, const char* impl, const Data& d, int reps, Make make) {
    std::vector<double> tb, tp, tn;
    size_t fn = 0, fp = 0, bytes = 0;
    for (int r = 0; r < reps; ++r) {
        double t0 = bench::now_ns();
        auto f = make(d.keys);
        double t1 = bench::now_ns();
        tb.push_back((t1 - t0) / d.keys.size());

        t0 = bench::now_ns();
        const size_t hp = bench::count_hits(*f, d.pos);
        t1 = bench::now_ns();
        tp.push_back((t1 - t0) / d.pos.size());

        t0 = bench::now_ns();
        const size_t hn = bench::count_hits(*f, d.neg);
        t1 = bench::now_ns();
        tn.push_back((t1 - t0) / d.neg.size());
        bench::do_not_optimize(hp + hn);

        fn = d.pos.size() - hp;
        fp = hn;
        bytes = f->size_in_bytes();
    }
    const double bpk = 8.0 * bytes / d.keys.size();
    const double fpr = static_cast<double>(fp) / d.neg.size();
    const double b = bench::median(tb), p = bench::median(tp), n = bench::median(tn);
    csv.row(pair, impl, d.keys.size(), bpk, fpr, fn, b, p, n);
    std::printf("  %-14s %-10s  bpk=%6.2f  fpr=%.3e  lažno-=%zu  izgr.=%6.1f ns  upit+=%5.1f ns  upit-=%5.1f ns\n",
                pair, impl, bpk, fpr, fn, b, p, n);
}

template <class T, class... A>
std::unique_ptr<T> make_unique_from(A&&... a) {
    return std::unique_ptr<T>(new T(std::forward<A>(a)...));
}

}  // namespace

int main(int argc, char** argv) {
    std::string dir = "results";
    for (int i = 1; i < argc; ++i)
        if (!std::strcmp(argv[i], "--out") && i + 1 < argc) dir = argv[++i];

    // n je izabran tako da referentni cuckoo (broj kanti = stepen dvojke) ima
    // popunjenost ~94%, blizu naših 95% — inače poređenje memorije ne bi bilo fer.
    const size_t n = 985'000, q = 10'000'000;
    const int reps = 3;
    Data d{bench::member_keys(n, 77), {}, bench::non_member_keys(q, 78)};
    d.pos = bench::shuffled_sample(d.keys, q, 79);

    std::printf("Poređenje sa referentnim implementacijama, n=%zu, %zu upita\n", n, q);
    bench::Csv csv(dir + "/reference_comparison.csv",
                   "pair,impl,n,bits_per_key,fpr,false_negatives,build_ns_per_key,query_pos_ns,query_neg_ns");
    using namespace filters;
    using Keys = std::vector<uint64_t>;

    measure(csv, "Bloom10", "nasa", d, reps, [](const Keys& k) { return make_unique_from<BloomFilter>(BloomFilter::build(k, 10)); });
    measure(csv, "Bloom10", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefBloom<10>>(k); });
    measure(csv, "Bloom16", "nasa", d, reps, [](const Keys& k) { return make_unique_from<BloomFilter>(BloomFilter::build(k, 16)); });
    measure(csv, "Bloom16", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefBloom<16>>(k); });

    measure(csv, "Cuckoo12", "nasa", d, reps, [](const Keys& k) { return make_unique_from<CuckooFilter<12>>(CuckooFilter<12>::build(k)); });
    measure(csv, "Cuckoo12", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefCuckoo<12>>(k); });
    measure(csv, "Cuckoo16", "nasa", d, reps, [](const Keys& k) { return make_unique_from<CuckooFilter<16>>(CuckooFilter<16>::build(k)); });
    measure(csv, "Cuckoo16", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefCuckoo<16>>(k); });

    measure(csv, "Xor8", "nasa", d, reps, [](const Keys& k) { return make_unique_from<XorFilter<8>>(XorFilter<8>::build(k)); });
    measure(csv, "Xor8", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefXor8>(k); });
    measure(csv, "Xor16", "nasa", d, reps, [](const Keys& k) { return make_unique_from<XorFilter<16>>(XorFilter<16>::build(k)); });
    measure(csv, "Xor16", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefXor16>(k); });

    measure(csv, "BinaryFuse8", "referentna", d, reps, [](const Keys& k) { return make_unique_from<RefBinaryFuse8>(k); });
    return 0;
}

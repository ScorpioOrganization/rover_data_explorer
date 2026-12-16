//! Pure helpers on sorted, non overlapping, half open interval lists `[t0, t1)`.
//!
//! Every function but [`normalize`] expects normalized input (sorted by `t0_ns`, no empty,
//! overlapping or touching intervals) and returns a normalized list.

use rde_model::Interval;

/// Sorts, drops empty intervals, merges overlapping and touching ones.
pub fn normalize(mut v: Vec<Interval>) -> Vec<Interval> {
    v.retain(|i| i.t1_ns > i.t0_ns);
    v.sort_by_key(|i| (i.t0_ns, i.t1_ns));
    let mut out: Vec<Interval> = Vec::with_capacity(v.len());
    for i in v {
        match out.last_mut() {
            Some(last) if i.t0_ns <= last.t1_ns => last.t1_ns = last.t1_ns.max(i.t1_ns),
            _ => out.push(i),
        }
    }
    out
}

/// The time in both lists.
pub fn intersect(a: &[Interval], b: &[Interval]) -> Vec<Interval> {
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        let t0 = a[i].t0_ns.max(b[j].t0_ns);
        let t1 = a[i].t1_ns.min(b[j].t1_ns);
        if t1 > t0 {
            out.push(Interval {
                t0_ns: t0,
                t1_ns: t1,
            });
        }
        if a[i].t1_ns < b[j].t1_ns {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

/// The time in `a` and not in `b`.
pub fn subtract(a: &[Interval], b: &[Interval]) -> Vec<Interval> {
    let mut out = Vec::new();
    let mut j = 0;
    for &x in a {
        let mut start = x.t0_ns;
        // Intervals of b that end before x starts cannot touch x or any later interval of a.
        while j < b.len() && b[j].t1_ns <= x.t0_ns {
            j += 1;
        }
        let mut k = j;
        while k < b.len() && b[k].t0_ns < x.t1_ns {
            if b[k].t0_ns > start {
                out.push(Interval {
                    t0_ns: start,
                    t1_ns: b[k].t0_ns,
                });
            }
            start = start.max(b[k].t1_ns);
            k += 1;
        }
        if x.t1_ns > start {
            out.push(Interval {
                t0_ns: start,
                t1_ns: x.t1_ns,
            });
        }
    }
    out
}

/// The parts of `a` inside `w`.
pub fn clip(a: &[Interval], w: Interval) -> Vec<Interval> {
    intersect(a, &[w])
}

/// Drops the intervals shorter than `min_ns`; one of exactly `min_ns` stays.
pub fn drop_shorter_than(a: &[Interval], min_ns: i64) -> Vec<Interval> {
    a.iter().copied().filter(|i| i.len_ns() >= min_ns).collect()
}

/// Summed length in ns.
pub fn total_ns(a: &[Interval]) -> i64 {
    a.iter().map(Interval::len_ns).sum()
}

/// Whether `t_ns` lies in one of the intervals.
pub fn contains(a: &[Interval], t_ns: i64) -> bool {
    let i = a.partition_point(|x| x.t1_ns <= t_ns);
    a.get(i).is_some_and(|x| x.t0_ns <= t_ns)
}

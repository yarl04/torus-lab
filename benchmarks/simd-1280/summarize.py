"""Пересчитать сводные таблицы из трёх CSV Torus Lab. Зависимости только из стандартной библиотеки."""
import csv
import math
from pathlib import Path
from statistics import median

HERE = Path(__file__).resolve().parent
ENGINES = ('WebAssembly', 'WebAssembly SIMD', 'TypeScript')
MODES = [(thread, engine) for thread in ('main', 'worker') for engine in ENGINES]
METRICS = ['fps', 'mean_frame_ms', 'p95_frame_ms', 'mean_render_ms', 'mean_interval_ms',
           'p95_interval_ms', 'p95_ui_delay_ms', 'buffer_mib', 'render_speedup_vs_scalar',
           'wasm_linear_mib', 'active_pixel_mib']
MIB = 2 ** 20


def p95(values):
    return sorted(values)[math.ceil(len(values) * .95) - 1]


def average(values):
    return sum(values) / len(values)


def summarize(rows, number):
    runs = []
    assert len(rows) == 6 * 120
    assert {row['size'] for row in rows} == {'1280'}
    assert {(row['radius'], row['gap_rad'], row['color'], row['view'], row['speed']) for row in rows} == {('0.42','0','0','0','1')}
    assert {int(row['active_pixel_bytes']) for row in rows} == {8 * 1280**2}
    assert {int(row['ui_timer_period_ms']) for row in rows} == {8}
    assert {row['pose'] for row in rows} == {str(i) for i in range(1,121)}
    assert len({(row['pose'], row['pitch'], row['roll']) for row in rows}) == 120
    baseline = {}
    for thread, engine in MODES:
        group = [r for r in rows if r['thread'] == thread and r['engine'] == engine]
        assert len(group) == len({row['pose'] for row in group}) == 120
        assert sorted([sum(r['block'] == b for r in group) for b in {r['block'] for r in group}]) == [60,60]
        assert len({r['buffer_bytes'] for r in group}) == 1
        assert len({r['wasm_linear_bytes'] for r in group}) == 1
        frames = [float(r['frame_ms']) for r in group]
        render = [float(r['render_ms']) for r in group]
        intervals = [float(r['interval_ms']) for r in group]
        delays = [float(s) for r in group for s in r['ui_delay_samples_ms'].split('|') if s]
        assert delays and min(intervals) > 0 and all(f >= v > 0 for f,v in zip(frames,render))
        if engine == 'WebAssembly':
            baseline[thread] = average(render)
        ratio = baseline[thread] / average(render) if engine == 'WebAssembly SIMD' else ''
        linear = group[0]['wasm_linear_bytes']
        runs.append(dict(run=number, thread=thread, engine=engine, size=1280, frames=len(frames),
                         fps=1000 / average(intervals), mean_frame_ms=average(frames), p95_frame_ms=p95(frames),
                         mean_render_ms=average(render), mean_interval_ms=average(intervals), p95_interval_ms=p95(intervals),
                         p95_ui_delay_ms=p95(delays), buffer_mib=int(group[0]['buffer_bytes']) / MIB,
                         render_speedup_vs_scalar=ratio, wasm_linear_mib=int(linear) / MIB if linear else '',
                         active_pixel_mib=int(group[0]['active_pixel_bytes']) / MIB,
                         timer_samples=len(delays), frames_over_60hz=sum(f>1000/60 for f in frames),
                         frames_over_30hz=sum(f>1000/30 for f in frames)))
    return runs


def save_csv(name, rows):
    with (HERE/name).open('w', encoding='utf-8', newline='') as fp:
        out = csv.DictWriter(fp, fieldnames=list(rows[0]))
        out.writeheader()
        out.writerows(rows)


def main():
    all_runs = []
    poses = set()
    for number in range(1,4):
        with (HERE/f'run-{number}.csv').open(encoding='utf-8-sig', newline='') as fp:
            rows = list(csv.DictReader(fp))
        poses.update((r['pose'], r['pitch'], r['roll']) for r in rows)
        all_runs.extend(summarize(rows,number))
    assert len(poses) == 120
    totals = []
    for thread, engine in MODES:
        runs = [r for r in all_runs if r['thread']==thread and r['engine']==engine]
        row = dict(thread=thread, engine=engine, size=1280, runs=len(runs), frames=sum(r['frames'] for r in runs))
        for key in METRICS:
            row[key] = median(r[key] for r in runs) if runs[0][key] != '' else ''
        for key in ('frames_over_60hz', 'frames_over_30hz'):
            row[key] = sum(r[key] for r in runs)
        totals.append(row)
    save_csv('summary.csv', all_runs)
    save_csv('medians.csv', totals)
    print('Проверено 3 прогона, 6 режимов, 120 поз и 2160 кадров.')


if __name__ == '__main__':
    main()

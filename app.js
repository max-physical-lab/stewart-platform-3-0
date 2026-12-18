(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('diagram');
  const ctx = canvas.getContext('2d');
  let dimensions;
  let source;
  let name;
  const pose = { x: 0, y: 0, z: 0, roll: 0, pitch: 0, yaw: 0 };
  const poseControls = new Map();
  let view = 'oblique';
  let model;

  const dimensionFields = [
    ['plateDiameter', '頂板直徑', 80, 800, 'mm'],
    ['upperRadius', '上接點半徑', 10, 350, 'mm'],
    ['baseRadius', '底座軸心半徑', 10, 350, 'mm'],
    ['crankLength', '曲柄長', 5, 250, 'mm'],
    ['rodLength', '連桿長', 10, 500, 'mm'],
    ['height', '頂板離軸心高度', 0, 500, 'mm'],
  ];
  const layoutFields = [
    ['upperHalfAngle', '上接點成對半角', 0, 59, '°'],
    ['baseHalfAngle', '底座軸心成對半角', 0, 59, '°'],
    ['plateClocking', '上下接點相對轉角', -180, 180, '°'],
    ['crankPlaneYaw', '曲柄平面方位偏角', -90, 90, '°'],
    ['crankPlaneLean', '曲柄平面偏離垂直', -90, 90, '°'],
  ];
  const poseFields = [
    ['x', 'X 平移', -250, 250, 'mm'],
    ['y', 'Y 平移', -250, 250, 'mm'],
    ['z', 'Z 平移', -250, 250, 'mm'],
    ['roll', 'Roll 側傾', -90, 90, '°'],
    ['pitch', 'Pitch 俯仰', -90, 90, '°'],
    ['yaw', 'Yaw 轉向', -180, 180, '°'],
  ];
  const display = value => String(Number(value.toFixed(2)));

  function mountControls(group, fields, state, controls = new Map()) {
    group.replaceChildren();
    for (const [key, label, min, max, unit] of fields) {
      const row = document.createElement('div');
      row.className = 'control';
      row.innerHTML = `<label for="${key}">${label}</label>
        <input type="range" aria-label="${label}（${unit}）" min="${min}" max="${max}" step="0.1">
        <input id="${key}" type="number" min="${min}" max="${max}" step="any" aria-describedby="${key}-unit">
        <span class="unit" id="${key}-unit">${unit}</span>`;
      group.append(row);
      const [slider, number] = row.querySelectorAll('input');
      function sync() {
        number.value = display(state[key]);
        slider.value = state[key];
      }
      slider.addEventListener('input', () => {
        state[key] = slider.valueAsNumber;
        sync();
        update();
      });
      number.addEventListener('input', () => {
        if (!Number.isFinite(number.valueAsNumber) || !number.validity.valid) return;
        state[key] = number.valueAsNumber;
        slider.value = state[key];
        update();
      });
      number.addEventListener('change', () => {
        if (Number.isFinite(number.valueAsNumber)) {
          state[key] = Math.max(min, Math.min(max, number.valueAsNumber));
        }
        sync();
        update();
      });
      controls.set(key, sync);
      sync();
    }
  }

  const mean = array => array.reduce((sum, value) => sum + value, 0) / array.length;
  const radius = ([x, y]) => Math.hypot(x, y);

  function loadConfiguration() {
    name = $('configuration').value;
    source = structuredClone(name === 'baseline' ? preset : candidates[name]);
    if (!source.dimensions) {
      const radii = source.legs.map(leg => radius(leg.upper));
      source.dimensions = {
        ...preset.dimensions,
        plateDiameter: Math.ceil(Math.max(...radii) + 10) * 2,
        upperRadius: mean(radii),
        baseRadius: mean(source.legs.map(leg => radius(leg.pivot))),
        rodLength: mean(source.legs.map(leg => leg.rod)),
        crankLength: mean(source.legs.map(leg => leg.crank)),
        height: source.center[2],
      };
    }
    dimensions = { ...source.dimensions };
    const fields = name === 'double' ? dimensionFields.map(([key, label, ...rest]) =>
      [key, key === 'baseRadius' ? '底座雙圈平均半徑' : label, ...rest]) : dimensionFields;
    mountControls($('dimensions'), fields, dimensions);
    $('layout-group').hidden = name === 'double';
    mountControls($('layout'), layoutFields, dimensions);
    const data = candidates[name].summary;
    const result = data.condition === null
      ? `約 ${data.firstFailureTilt.toFixed(1)}° 起有方向無解`
      : `最差條件數 ${data.condition.toFixed(3)}`;
    $('benchmark').textContent = `預設構型 · 全向 15°｜${result}｜水平 ${data.neutral.toFixed(3)}`;
    update();
  }

  function showPose(values) {
    Object.assign(pose, values);
    for (const sync of poseControls.values()) sync();
    update();
  }

  function circle(radius, at) {
    return Array.from({ length: 72 }, (_, i) => {
      const theta = i * Math.PI / 36;
      return at([radius * Math.cos(theta), radius * Math.sin(theta), 0]);
    });
  }

  const cameras = {
    oblique: [36, 25],
    top: [0, 90],
    side: [0, 0],
  };
  const colors = { plate: '#077b7d', rod: '#26668b', crank: '#ae5b15', gap: '#ad312c', base: '#697e8b' };

  function draw() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    const [az, el] = cameras[view].map(deg => deg * Math.PI / 180);
    const project = ([x, y, z]) => [
      x * Math.cos(az) + y * Math.sin(az),
      (x * Math.sin(az) - y * Math.cos(az)) * Math.sin(el) - z * Math.cos(el),
    ];
    const baseRings = new Map();
    for (const { pivot } of model.legs) {
      const key = `${radius(pivot).toFixed(2)}:${pivot[2].toFixed(2)}`;
      const ring = baseRings.get(key) || { radius: radius(pivot), height: pivot[2], count: 0 };
      ring.count += 1;
      baseRings.set(key, ring);
    }
    const base = [...baseRings.values()].filter(ring => ring.count >= 3)
      .map(ring => circle(ring.radius, ([x, y]) => [x, y, ring.height]));
    const foundationRadius = Math.max(...model.legs.map(leg => radius(leg.pivot))) + 12;
    const foundation = circle(foundationRadius, ([x, y]) => [x, y, 0]);
    const top = circle(dimensions.plateDiameter / 2, model.toWorld);
    const orbits = $('show-orbits').checked
      ? model.legs.map(leg => Array.from({ length: 48 }, (_, i) => leg.orbit(i * 7.5)))
      : [];
    const points = [...foundation, ...base.flat(), ...top, ...orbits.flat(), ...model.legs.flatMap(leg => [leg.pivot, leg.tip, leg.upper])].map(project);
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const bounds = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [left, right, low, high] = bounds;
    const scale = Math.min((width - 68) / Math.max(1, right - left), (height - 68) / Math.max(1, high - low));
    const screen = point => {
      const [x, y] = project(point);
      return [width / 2 + (x - (left + right) / 2) * scale, height / 2 + (y - (low + high) / 2) * scale];
    };
    function path(points, stroke, width, { close = false, fill, dashed = false } = {}) {
      ctx.beginPath();
      ctx.moveTo(...screen(points[0]));
      for (const point of points.slice(1)) ctx.lineTo(...screen(point));
      if (close) ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [5, 5] : []);
      ctx.stroke();
    }
    function dot(point, color, size) {
      ctx.beginPath();
      ctx.arc(...screen(point), size, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    for (let x = width / 2 % 22; x < width; x += 22) {
      for (let y = height / 2 % 22; y < height; y += 22) {
        ctx.fillStyle = '#d5e1e6';
        ctx.fillRect(x, y, 1, 1);
      }
    }
    path(foundation, '#aabcc4', 1, { close: true, fill: '#e6edf0' });
    for (const ring of base) path(ring, colors.base, 1, { close: true, dashed: true });
    for (const { pivot } of model.legs) {
      if (pivot[2] > 0.1) path([[pivot[0], pivot[1], 0], pivot], '#8298a4', 1, { dashed: true });
    }
    path(top, colors.plate, 1.6, { close: true, fill: '#e2f1ee' });
    const anchors = model.legs.map(leg => leg.upper);
    path(anchors, '#63a6a4', 1, { close: true, dashed: true });
    for (const orbit of orbits) path(orbit, '#ae784f', 1, { close: true, dashed: true });

    for (const leg of model.legs) {
      path([leg.pivot, leg.tip], colors.crank, 2.4);
      path([leg.tip, leg.upper], leg.reachable ? colors.rod : colors.gap, 2.2, { dashed: !leg.reachable });
      dot(leg.pivot, colors.base, 3.5);
      dot(leg.tip, colors.crank, 3.5);
    }
    const [cx, cy] = screen(model.center);
    ctx.font = '600 12px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    model.legs.forEach((leg, i) => {
      const color = leg.reachable ? colors.plate : colors.gap;
      dot(leg.upper, color, 4.5);
      const [x, y] = screen(leg.upper);
      const distance = Math.hypot(x - cx, y - cy) || 1;
      const labelX = x + (x - cx) * 18 / distance;
      const labelY = y + (y - cy) * 18 / distance;
      ctx.strokeStyle = '#f6f9fa';
      ctx.lineWidth = 4;
      ctx.strokeText(String(i + 1), labelX, labelY);
      ctx.fillStyle = color;
      ctx.fillText(String(i + 1), labelX, labelY);
    });
  }

  const angleCells = preset.legs.map((_, index) => {
    const cell = document.createElement('div');
    cell.className = 'angle';
    cell.innerHTML = `腿 ${index + 1}<strong></strong>`;
    $('angles').append(cell);
    return cell;
  });

  function update() {
    model = geometry.solve(source, dimensions, pose);
    const count = model.legs.filter(leg => leg.reachable).length;
    const closure = $('closure');
    closure.textContent = count === 6 ? '6 / 6 腿閉合' : `${count} / 6 腿閉合 · 有腿無解`;
    closure.classList.toggle('warn', count !== 6);
    const rim = $('rim');
    const upperMax = Math.max(...source.legs.map(leg => radius(leg.upper)));
    rim.textContent = upperMax * dimensions.upperRadius / source.dimensions.upperRadius > dimensions.plateDiameter / 2
      ? '上接點超出頂板外緣' : '';
    rim.classList.toggle('warn', Boolean(rim.textContent));
    model.legs.forEach((leg, i) => {
      const cell = angleCells[i];
      cell.classList.toggle('warn', !leg.reachable || leg.free);
      const output = cell.querySelector('strong');
      output.textContent = leg.reachable
        ? (leg.free ? '角度自由' : `${Math.abs(leg.angle) < .05 ? '0.0' : leg.angle.toFixed(1)}°`)
        : `${leg.gap.toFixed(1)} mm`;
      output.title = leg.reachable ? '相對此腿基準方向的曲柄角' : '連桿長度與最近可接距離之差';
    });
    draw();
  }

  for (const button of document.querySelectorAll('[data-view]')) {
    button.addEventListener('click', () => {
      view = button.dataset.view;
      for (const option of document.querySelectorAll('[data-view]')) {
        option.setAttribute('aria-pressed', String(option === button));
      }
      draw();
    });
  }
  mountControls($('pose'), poseFields, pose, poseControls);
  $('configuration').addEventListener('change', loadConfiguration);
  $('show-orbits').addEventListener('change', draw);
  $('reset').addEventListener('click', () => {
    Object.keys(pose).forEach(key => { pose[key] = 0; });
    for (const sync of poseControls.values()) sync();
    loadConfiguration();
  });
  $('worst-pose').addEventListener('click', () => {
    const [roll, pitch, yaw] = candidates[name].summary.euler;
    showPose({ x: 0, y: 0, z: 0, roll, pitch, yaw });
  });
  window.addEventListener('resize', draw);
  new ResizeObserver(draw).observe(canvas);
  const requested = new URLSearchParams(location.search).get('configuration');
  if (Object.hasOwn(candidates, requested)) $('configuration').value = requested;
  loadConfiguration();
})();

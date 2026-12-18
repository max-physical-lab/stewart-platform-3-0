(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('diagram');
  const ctx = canvas.getContext('2d');
  const dimensions = { ...preset.dimensions };
  const pose = { x: 0, y: 0, z: 0, roll: 0, pitch: 0, yaw: 0 };
  const resets = [];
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

  function mountControls(group, fields, state) {
    for (const [key, label, min, max, unit] of fields) {
      const row = document.createElement('div');
      row.className = 'control';
      row.innerHTML = `<label for="${key}">${label}</label>
        <input type="range" aria-label="${label}（${unit}）" min="${min}" max="${max}" step="0.1">
        <input id="${key}" type="number" min="${min}" max="${max}" step="any" aria-describedby="${key}-unit">
        <span class="unit" id="${key}-unit">${unit}</span>`;
      group.append(row);
      const [slider, number] = row.querySelectorAll('input');
      const initial = state[key];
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
      resets.push(() => {
        state[key] = initial;
        sync();
      });
      sync();
    }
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
    const baseZ = preset.legs[0].pivot[2];
    const base = circle(dimensions.baseRadius, ([x, y]) => [x, y, baseZ]);
    const top = circle(dimensions.plateDiameter / 2, model.toWorld);
    const orbits = $('show-orbits').checked
      ? model.legs.map(leg => Array.from({ length: 48 }, (_, i) => leg.orbit(i * 7.5)))
      : [];
    const points = [...base, ...top, ...orbits.flat(), ...model.legs.flatMap(leg => [leg.pivot, leg.tip, leg.upper])].map(project);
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
    path(base, colors.base, 1, { close: true, dashed: true });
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
    model = geometry.solve(preset, dimensions, pose);
    const count = model.legs.filter(leg => leg.reachable).length;
    const closure = $('closure');
    closure.textContent = count === 6 ? '6 / 6 腿閉合' : `${count} / 6 腿閉合 · 有腿無解`;
    closure.classList.toggle('warn', count !== 6);
    const rim = $('rim');
    rim.textContent = dimensions.upperRadius > dimensions.plateDiameter / 2 ? '上接點超出頂板外緣' : '';
    rim.classList.toggle('warn', Boolean(rim.textContent));
    model.legs.forEach((leg, i) => {
      const cell = angleCells[i];
      cell.classList.toggle('warn', !leg.reachable || leg.free);
      const output = cell.querySelector('strong');
      output.textContent = leg.reachable
        ? (leg.free ? '角度自由' : `${Math.abs(leg.angle) < .05 ? '0.0' : leg.angle.toFixed(1)}°`)
        : `${leg.gap.toFixed(1)} mm`;
      output.title = leg.reachable ? '相對 2.0 零位的曲柄角' : '連桿長度與最近可接距離之差';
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
  mountControls($('dimensions'), dimensionFields, dimensions);
  mountControls($('layout'), layoutFields, dimensions);
  mountControls($('pose'), poseFields, pose);
  $('show-orbits').addEventListener('change', draw);
  $('reset').addEventListener('click', () => {
    resets.forEach(reset => reset());
    update();
  });
  window.addEventListener('resize', draw);
  new ResizeObserver(draw).observe(canvas);
  update();
})();

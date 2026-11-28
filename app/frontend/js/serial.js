/**
 * USB Serial UI Manager (PAROL6-python-API/app)
 */
class SerialUI {
  constructor() {
    this.portSelect = document.getElementById('serial-port-select');
    this.baudSelect = document.getElementById('serial-baudrate-select');
    this.btnConnect = document.getElementById('btn-connect-usb');
    this.btnRefresh = document.getElementById('btn-refresh-ports');
    this.btnEnable = document.getElementById('btn-toggle-enable');
    this.btnEStop = document.getElementById('btn-estop');
    this.terminal = document.getElementById('serial-terminal');
    this.manualInput = document.getElementById('manual-gcode-input');
    this.btnManualSend = document.getElementById('btn-manual-send');
    this.btnClearTerm = document.getElementById('btn-clear-term');

    this.isConnected = false;
    this.motorsEnabled = false;
    this.sensorPollTimer = null;
    this.silentPollPending = false;
    this._jogTimer = null;
    this._lastJogSentAt = 0;
    this.setupListeners();
    this.setupMotorSettingsUI();
    this.refreshPorts();
    setInterval(() => {
      if (!this.isConnected) this.refreshPorts();
    }, 3000);
  }

  setupListeners() {
    this.btnRefresh.onclick = () => this.refreshPorts();
    this.btnConnect.onclick = () => this.toggleConnect();
    if (this.btnEnable) this.btnEnable.onclick = () => this.toggleMotorsEnable();
    this.btnEStop.onclick = () => this.triggerEStop();

    const btnPoll = document.getElementById('btn-poll-sensors');
    if (btnPoll) btnPoll.onclick = () => this.pollSensorsOnce(false);

    this.btnManualSend.onclick = () => this.sendManualCommand();
    this.manualInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.sendManualCommand();
    });

    this.btnClearTerm.onclick = () => {
      this.terminal.innerHTML = '';
    };
  }

  async refreshPorts() {
    try {
      const res = await fetch('/api/ports');
      const data = await res.json();
      const prevVal = this.portSelect.value;
      const sig = data.ports.map(p => `${p.port}:${p.is_stm32}`).join('|');
      if (this._lastPortsSig === sig && this.portSelect.options.length > 0) return;
      this._lastPortsSig = sig;
      this.portSelect.innerHTML = '';

      if (data.ports.length === 0) {
        this.portSelect.innerHTML = '<option value="">Không tìm thấy cổng COM</option>';
        return;
      }

      data.ports.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.port;
        opt.innerText = `${p.port} (${p.description})`;
        if (prevVal && p.port === prevVal) {
          opt.selected = true;
        } else if (!prevVal && p.is_stm32) {
          opt.selected = true;
        }
        this.portSelect.appendChild(opt);
      });
    } catch (e) {
      console.warn("Could not query ports:", e);
    }
  }

  async toggleConnect() {
    if (this.isConnected) {
      try {
        await fetch('/api/disconnect', { method: 'POST' });
        this.isConnected = false;
        this.setEnableButtonState(false);
        this.stopSensorPolling();
        this.updateLimitLEDs([null, null, null, null, null, null]);
        this.btnConnect.innerText = "Kết Nối";
        this.btnConnect.classList.remove('btn-danger');
        this.btnConnect.classList.add('btn-primary');
        this.logMessage("SYS", "Đã ngắt kết nối cổng USB");
      } catch (e) {
        alert("Lỗi ngắt kết nối: " + e.message);
      }
    } else {
      const port = this.portSelect.value;
      const baud = parseInt(this.baudSelect.value);
      if (!port) {
        alert("Vui lòng chọn cổng COM!");
        return;
      }

      try {
        const res = await fetch('/api/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: port, baudrate: baud })
        });
        const data = await res.json();
        if (data.success) {
          this.isConnected = true;
          this.btnConnect.innerText = "Ngắt Kết Nối";
          this.btnConnect.classList.remove('btn-primary');
          this.btnConnect.classList.add('btn-danger');
          this.logMessage("SYS", `Đã kết nối thành công tới ${port} @ ${baud} bps`);
          this.startSensorPolling();
        } else {
          alert("Không thể kết nối cổng: " + (data.error || "Lỗi không xác định"));
        }
      } catch (e) {
        alert("Lỗi gọi API: " + e.message);
      }
    }
  }

  async triggerEStop() {
    try {
      await fetch('/api/emergency_stop', { method: 'POST' });
      this.setEnableButtonState(false);
      this.logMessage("ERR", "⛔ DỪNG KHẨN CẤP (E-STOP) ĐÃ ĐƯỢC KÍCH HOẠT!");
    } catch (e) {
      alert("Lỗi E-Stop: " + e.message);
    }
  }

  setEnableButtonState(enabled) {
    this.motorsEnabled = !!enabled;
    if (!this.btnEnable) return;
    if (this.motorsEnabled) {
      this.btnEnable.innerText = '⚡ EN: BẬT';
      this.btnEnable.classList.add('btn-success');
      this.btnEnable.style.borderColor = '#22c55e';
    } else {
      this.btnEnable.innerText = '⚡ Enable';
      this.btnEnable.classList.remove('btn-success');
      this.btnEnable.style.borderColor = '#64748b';
    }
  }

  async toggleMotorsEnable() {
    if (!this.isConnected) {
      alert('⚠️ Chưa kết nối USB STM32! Hãy chọn cổng COM và bấm Kết Nối trước.');
      return;
    }
    const nextState = !this.motorsEnabled;
    const cmd = nextState ? 'M17' : 'M18';
    this.logMessage('TX', cmd);
    try {
      await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd })
      });
      this.setEnableButtonState(nextState);
    } catch (e) {
      alert('Lỗi bật/tắt Enable động cơ: ' + e.message);
    }
  }

  async sendManualCommand() {
    const text = this.manualInput.value.trim();
    if (!text) return;

    this.logMessage("TX", text);
    this.manualInput.value = '';

    try {
      await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: text })
      });
    } catch (e) {
      this.logMessage("ERR", "Lỗi gửi lệnh: " + e.message);
    }
  }

  logMessage(direction, msg) {
    // Parse sensor status lines: "POS: ... | SENS: S1=0 S2=1 ..."
    if (direction === 'RX' && typeof msg === 'string' && msg.includes('SENS:')) {
      const states = [];
      for (let i = 1; i <= 6; i++) {
        const m = msg.match(new RegExp(`S${i}=([01])`));
        states.push(m ? parseInt(m[1], 10) : null);
      }
      this.updateLimitLEDs(states);
      if (this.silentPollPending) {
        this.silentPollPending = false;
        return; // Don't spam terminal during background sensor polling
      }
    }

    const line = document.createElement('div');
    line.className = 'term-line';
    const time = new Date().toTimeString().split(' ')[0];

    let dirClass = direction.toLowerCase();
    line.innerHTML = `
      <span class="term-time">[${time}]</span>
      <span class="term-dir ${dirClass}">[${direction}]</span>
      <span class="term-msg">${msg}</span>
    `;

    this.terminal.appendChild(line);
    this.terminal.scrollTop = this.terminal.scrollHeight;
  }

  updateLimitLEDs(states) {
    const invertLed = !!this.getMotorSettings().invert_limit_led;
    for (let i = 0; i < 6; i++) {
      const el = document.getElementById(`limit-led-${i + 1}`);
      if (!el) continue;
      let st = states[i];
      if (invertLed && (st === 0 || st === 1)) {
        st = st === 1 ? 0 : 1;
      }
      if (st === 1) {
        el.style.background = '#ef4444';
        el.style.boxShadow = '0 0 8px #ef4444';
      } else if (st === 0) {
        el.style.background = '#22c55e';
        el.style.boxShadow = '0 0 4px rgba(34,197,94,0.6)';
      } else {
        el.style.background = '#475569';
        el.style.boxShadow = 'none';
      }
    }
  }

  async pollSensorsOnce(silent = true) {
    if (!this.isConnected) return;
    try {
      if (silent) this.silentPollPending = true;
      await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'M114' })
      });
    } catch (_) { }
  }

  startSensorPolling() {
    this.stopSensorPolling();
    this.pollSensorsOnce(false);
    this.sensorPollTimer = setInterval(() => this.pollSensorsOnce(true), 600);
  }

  stopSensorPolling() {
    if (this.sensorPollTimer) {
      clearInterval(this.sensorPollTimer);
      this.sensorPollTimer = null;
    }
  }

  getMotorSettings() {
    const defaults = {
      speed: 1000,
      max_steps_sec: 4000,
      accel: 2500,
      limit_active_level: 0,
      en_active_level: 0,
      invert_limit_led: false,
      ppr: [3200, 3200, 3200, 3200, 3200, 3200],
      gear: [6.4, 20.0, 18.1, 4.0, 4.0, 10.0],
      invert: [false, false, false, false, false, false],
      invert_limit: [false, false, false, false, false, false]
    };
    try {
      const raw = localStorage.getItem('parol6_motor_settings');
      return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
    } catch (_) {
      return defaults;
    }
  }

  setupMotorSettingsUI() {
    const tbody = document.getElementById('cfg-axes-table-body');
    const cfg = this.getMotorSettings();

    if (tbody) {
      tbody.innerHTML = [0, 1, 2, 3, 4, 5].map(i => `
        <tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
          <td style="padding: 3px 2px; font-weight: 600;">J${i + 1}</td>
          <td style="padding: 2px;"><input type="number" id="cfg-ppr-${i}" class="num-input" style="width: 66px; text-align: left;" min="200" max="51200" step="200" value="${cfg.ppr[i]}"></td>
          <td style="padding: 2px;"><input type="number" id="cfg-gear-${i}" class="num-input" style="width: 56px; text-align: left;" min="0.1" max="200" step="0.1" value="${cfg.gear[i]}"></td>
          <td style="padding: 2px; text-align: center;"><input type="checkbox" id="cfg-inv-${i}" ${cfg.invert[i] ? 'checked' : ''}></td>
          <td style="padding: 2px; text-align: center;"><input type="checkbox" id="cfg-inv-lim-${i}" ${cfg.invert_limit && cfg.invert_limit[i] ? 'checked' : ''}></td>
        </tr>
      `).join('');
    }

    const elSpeed = document.getElementById('cfg-motor-speed');
    const elMax = document.getElementById('cfg-motor-max-steps');
    const elAccel = document.getElementById('cfg-motor-accel');
    const elLimitLvl = document.getElementById('cfg-limit-active-level');
    const elEnLvl = document.getElementById('cfg-en-active-level');
    const elInvLed = document.getElementById('cfg-invert-limit-led');

    if (elSpeed) elSpeed.value = cfg.speed;
    if (elMax) elMax.value = cfg.max_steps_sec;
    if (elAccel) elAccel.value = cfg.accel;
    if (elLimitLvl) elLimitLvl.value = String(cfg.limit_active_level);
    if (elEnLvl) elEnLvl.value = String(cfg.en_active_level);
    if (elInvLed) elInvLed.checked = !!cfg.invert_limit_led;

    const readFromUI = () => {
      const next = {
        speed: Math.max(50, parseFloat(elSpeed?.value ?? 1000) || 1000),
        max_steps_sec: Math.max(200, parseFloat(elMax?.value ?? 4000) || 4000),
        accel: Math.max(100, parseFloat(elAccel?.value ?? 2500) || 2500),
        limit_active_level: parseInt(elLimitLvl?.value ?? '0', 10) || 0,
        en_active_level: parseInt(elEnLvl?.value ?? '0', 10) || 0,
        invert_limit_led: elInvLed ? !!elInvLed.checked : false,
        ppr: [0, 1, 2, 3, 4, 5].map(i => Math.max(200, parseFloat(document.getElementById(`cfg-ppr-${i}`)?.value ?? 3200) || 3200)),
        gear: [0, 1, 2, 3, 4, 5].map(i => Math.max(0.1, parseFloat(document.getElementById(`cfg-gear-${i}`)?.value ?? 1) || 1)),
        invert: [0, 1, 2, 3, 4, 5].map(i => !!document.getElementById(`cfg-inv-${i}`)?.checked),
        invert_limit: [0, 1, 2, 3, 4, 5].map(i => !!document.getElementById(`cfg-inv-lim-${i}`)?.checked)
      };
      try {
        localStorage.setItem('parol6_motor_settings', JSON.stringify(next));
      } catch (_) { }
      return next;
    };

    const onSettingChanged = () => {
      const next = readFromUI();
      if (this.isConnected) {
        this.pushSettingsToSTM32(next, true);
      }
    };

    [elSpeed, elMax, elAccel, elLimitLvl, elEnLvl].forEach(el => {
      if (el) el.addEventListener('change', onSettingChanged);
    });
    for (let i = 0; i < 6; i++) {
      ['ppr', 'gear', 'inv', 'inv-lim'].forEach(prefix => {
        const el = document.getElementById(`cfg-${prefix}-${i}`);
        if (el) el.addEventListener('change', onSettingChanged);
      });
    }
    if (elInvLed) {
      elInvLed.addEventListener('change', () => {
        readFromUI();
        if (this.isConnected && typeof this.pollSensorsOnce === 'function') {
          this.pollSensorsOnce(true);
        }
      });
    }

    const btnSave = document.getElementById('btn-save-robot-settings');
    if (btnSave) {
      btnSave.onclick = () => {
        const next = readFromUI();
        if (this.isConnected) {
          this.pushSettingsToSTM32(next, true);
        }
        alert('✅ Đã lưu tham số động cơ, xung/vòng và mức cảm biến!');
      };
    }

    const btnPush = document.getElementById('btn-push-stm32-settings');
    if (btnPush) {
      btnPush.onclick = () => this.pushSettingsToSTM32(readFromUI(), false);
    }
  }

  async pushSettingsToSTM32(cfg, silent = false) {
    if (!this.isConnected) {
      if (!silent) {
        alert('⚠️ Chưa kết nối USB STM32! Hãy kết nối cổng COM trước khi nạp tham số.');
      }
      return;
    }
    const stepsPerDeg = cfg.ppr.map((ppr, i) => ((ppr * cfg.gear[i]) / 360.0).toFixed(4));
    const dirs = cfg.invert.map(v => (v ? 1 : 0));
    const limInvs = (Array.isArray(cfg.invert_limit) ? cfg.invert_limit : [false, false, false, false, false, false]).map(v => (v ? 1 : 0));
    const cmds = [
      `$CFG,STEPS,${stepsPerDeg.join(',')}`,
      `$CFG,DIR,${dirs.join(',')}`,
      `$CFG,LIMINV,${limInvs.join(',')}`,
      `$CFG,LEVEL,${cfg.en_active_level},${cfg.limit_active_level}`,
      `$CFG,ACCEL,${cfg.accel},${cfg.max_steps_sec}`
    ];
    try {
      for (const cmd of cmds) {
        this.logMessage('TX', cmd);
        await fetch('/api/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: cmd })
        });
      }
      if (!silent) {
        alert('✅ Đã gửi cấu hình tốc độ, xung/vòng, chiều quay và mức cảm biến xuống STM32!');
      }
    } catch (e) {
      if (!silent) {
        alert('Lỗi gửi cấu hình xuống STM32: ' + e.message);
      }
    }
  }

  sendJointJog(jointsDeg, throttled = true) {
    if (!this.isConnected || !Array.isArray(jointsDeg) || jointsDeg.length < 6) return;
    const speed = this.getMotorSettings().speed || 1000;
    const cmd = `$MJ,${jointsDeg.slice(0, 6).map(v => (parseFloat(v) || 0).toFixed(2)).join(',')},${speed}`;

    const dispatch = () => {
      this._lastJogSentAt = Date.now();
      fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd })
      }).catch(() => { });
    };

    if (!throttled) {
      if (this._jogTimer) {
        clearTimeout(this._jogTimer);
        this._jogTimer = null;
      }
      dispatch();
      return;
    }

    const elapsed = Date.now() - this._lastJogSentAt;
    if (elapsed >= 90) {
      dispatch();
    } else {
      if (this._jogTimer) clearTimeout(this._jogTimer);
      this._jogTimer = setTimeout(dispatch, 90 - elapsed);
    }
  }
}

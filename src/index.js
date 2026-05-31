const { EventEmitter } = require('events');
const os = require('os');

class SystemMonitor extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      interval: config.interval || 5000,
      thresholds: {
        cpu: config.thresholds?.cpu || 80,
        memory: config.thresholds?.memory || 85,
        disk: config.thresholds?.disk || 90,
        ...config.thresholds
      },
      ...config
    };

    this.metrics = {
      cpu: 0,
      memory: 0,
      uptime: 0,
      loadAvg: []
    };

    this.timer = null;
  }

  start() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.collect();
    }, this.config.interval);

    this.collect();
    this.emit('started');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.emit('stopped');
    }
  }

  collect() {
    const cpus = os.cpus();
    let totalIdle = 0;
    let totalTick = 0;

    for (const cpu of cpus) {
      for (const type in cpu.times) {
        totalTick += cpu.times[type];
      }
      totalIdle += cpu.times.idle;
    }

    const idle = totalIdle / cpus.length;
    const total = totalTick / cpus.length;
    const cpuUsage = 100 - Math.floor((idle / total) * 100);

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memoryUsage = Math.floor(((totalMem - freeMem) / totalMem) * 100);

    this.metrics = {
      cpu: cpuUsage,
      memory: memoryUsage,
      uptime: os.uptime(),
      loadAvg: os.loadavg(),
      freeMem,
      totalMem
    };

    this.emit('metrics', this.metrics);

    if (cpuUsage > this.config.thresholds.cpu) {
      this.emit('alert', {
        type: 'cpu',
        value: cpuUsage,
        threshold: this.config.thresholds.cpu
      });
    }

    if (memoryUsage > this.config.thresholds.memory) {
      this.emit('alert', {
        type: 'memory',
        value: memoryUsage,
        threshold: this.config.thresholds.memory
      });
    }
  }

  getMetrics() {
    return this.metrics;
  }
}

class ProcessMonitor extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      interval: config.interval || 5000,
      ...config
    };

    this.metrics = {
      memory: 0,
      cpu: 0,
      uptime: 0
    };

    this.timer = null;
    this.lastCpuUsage = process.cpuUsage();
    this.lastTime = Date.now();
  }

  start() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.collect();
    }, this.config.interval);

    this.collect();
    this.emit('started');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.emit('stopped');
    }
  }

  collect() {
    const memUsage = process.memoryUsage();
    const cpuUsage = process.cpuUsage(this.lastCpuUsage);
    const now = Date.now();
    const elapsed = now - this.lastTime;

    const cpuPercent = ((cpuUsage.user + cpuUsage.system) / (elapsed * 1000)) * 100;

    this.metrics = {
      memory: Math.floor(memUsage.heapUsed / 1024 / 1024),
      memoryTotal: Math.floor(memUsage.heapTotal / 1024 / 1024),
      cpu: Math.floor(cpuPercent),
      uptime: Math.floor(process.uptime())
    };

    this.lastCpuUsage = process.cpuUsage();
    this.lastTime = now;

    this.emit('metrics', this.metrics);
  }

  getMetrics() {
    return this.metrics;
  }
}

class HealthChecker extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      interval: config.interval || 30000,
      timeout: config.timeout || 5000,
      ...config
    };

    this.checks = new Map();
    this.results = new Map();
    this.timer = null;
  }

  addCheck(name, fn) {
    this.checks.set(name, fn);
  }

  removeCheck(name) {
    this.checks.delete(name);
    this.results.delete(name);
  }

  start() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.runChecks();
    }, this.config.interval);

    this.runChecks();
    this.emit('started');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.emit('stopped');
    }
  }

  async runChecks() {
    const results = new Map();

    for (const [name, fn] of this.checks.entries()) {
      try {
        const result = await Promise.race([
          fn(),
          this._timeout(this.config.timeout)
        ]);

        results.set(name, {
          status: 'healthy',
          result,
          timestamp: Date.now()
        });
      } catch (error) {
        results.set(name, {
          status: 'unhealthy',
          error: error.message,
          timestamp: Date.now()
        });

        this.emit('unhealthy', { name, error });
      }
    }

    this.results = results;
    this.emit('checks', Object.fromEntries(results));
  }

  _timeout(ms) {
    return new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Check timeout')), ms);
    });
  }

  getResults() {
    return Object.fromEntries(this.results);
  }

  isHealthy() {
    for (const result of this.results.values()) {
      if (result.status !== 'healthy') {
        return false;
      }
    }
    return true;
  }
}

class AlertManager extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      cooldown: config.cooldown || 60000,
      ...config
    };

    this.alerts = new Map();
    this.handlers = [];
  }

  addHandler(handler) {
    this.handlers.push(handler);
  }

  async trigger(alert) {
    const key = `${alert.type}:${alert.value}`;
    const lastAlert = this.alerts.get(key);

    if (lastAlert && Date.now() - lastAlert < this.config.cooldown) {
      return;
    }

    this.alerts.set(key, Date.now());
    this.emit('alert', alert);

    for (const handler of this.handlers) {
      try {
        await handler(alert);
      } catch (error) {
        this.emit('error', { handler, error });
      }
    }
  }

  clear(type) {
    if (type) {
      for (const key of this.alerts.keys()) {
        if (key.startsWith(type + ':')) {
          this.alerts.delete(key);
        }
      }
    } else {
      this.alerts.clear();
    }
  }
}

module.exports = {
  SystemMonitor,
  ProcessMonitor,
  HealthChecker,
  AlertManager
};

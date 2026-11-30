// 门禁协调器：区分“只在开播后可调用的导出”，并协调异步初始化的完成信号。
// 插件的依赖包装模块通过本模块拿到受控访问点；状态由运行时在装载/切台时驱动。

/** instanceKey -> 状态记录 */
const states = new Map();

export const gateCoordinator = {
  /** 运行时在实例登记时调用 */
  register(key, { gatedBindings = [] } = {}) {
    states.set(key, {
      onAir: false,
      initDone: false,
      initError: null,
      initPromise: null,
      resolveInit: null,
      gatedBindings: new Set(gatedBindings),
    });
  },

  unregister(key) {
    states.delete(key);
  },

  /** 运行时在开始异步初始化时调用，返回完成/失败的控制柄 */
  beginInit(key) {
    const s = states.get(key);
    s.initPromise = new Promise((resolve, reject) => {
      s.resolveInit = (v) => {
        s.initDone = true;
        resolve(v);
      };
      s.rejectInit = (err) => {
        s.initError = err;
        reject(err);
      };
    });
    return s.initPromise;
  },

  markInitDone(key, value) {
    states.get(key).resolveInit(value);
  },

  markInitFailed(key, err) {
    states.get(key).rejectInit(err);
  },

  setOnAir(key, onAir) {
    states.get(key).onAir = onAir;
  },

  isOnAir(key) {
    return states.get(key)?.onAir === true;
  },

  /**
   * 等待某实例完成初始化。用于声明了“等待对方异步初始化”的依赖。
   * 没有完成来源（实例不存在或初始化已失败）时抛带位置说明的错误。
   */
  async awaitInit(targetKey, binding, ownerKey) {
    const s = states.get(targetKey);
    if (!s) {
      const err = new Error(
        `实例 ${ownerKey} 等待不存在的初始化来源 ${targetKey}（导出 ${binding}）`
      );
      err.code = 'INIT_SOURCE_MISSING';
      throw err;
    }
    if (s.initError) {
      const err = new Error(
        `实例 ${ownerKey} 等待的 ${targetKey} 初始化已失败，无法取得导出 ${binding}：${s.initError.message}`
      );
      err.code = 'INIT_SOURCE_FAILED';
      err.cause = s.initError;
      throw err;
    }
    if (!s.initPromise) {
      const err = new Error(
        `实例 ${ownerKey} 等待 ${targetKey} 的初始化，但该实例没有异步初始化来源（导出 ${binding}）`
      );
      err.code = 'INIT_SOURCE_ABSENT';
      throw err;
    }
    await s.initPromise;
  },

  /**
   * live 模式门禁：每次读取都检查开播状态。
   * 返回一个带 valueOf/调用能力的受控访问对象不现实（函数/原始值语义各异），
   * 因此对“开播后导出”统一以 getter 函数式访问点暴露，并在读取处校验。
   */
  makeGatedLive(targetKey, binding, read) {
    return function gatedLiveAccess(...args) {
      const s = states.get(targetKey);
      if (!s || !s.onAir) {
        const err = new Error(
          `导出 ${targetKey}#${binding} 仅在开播后可调用，当前实例尚未开播`
        );
        err.code = 'GATED_BEFORE_AIR';
        throw err;
      }
      const value = read();
      return typeof value === 'function' ? value(...args) : value;
    };
  },

  /** value 模式门禁：快照本身也只能在开播后读取 */
  makeGatedValue(targetKey, binding, read) {
    let snapshot;
    let taken = false;
    return function gatedValueAccess(...args) {
      const s = states.get(targetKey);
      if (!s || !s.onAir) {
        const err = new Error(
          `导出 ${targetKey}#${binding} 仅在开播后可调用，当前实例尚未开播`
        );
        err.code = 'GATED_BEFORE_AIR';
        throw err;
      }
      if (!taken) {
        snapshot = read();
        taken = true;
      }
      return typeof snapshot === 'function' ? snapshot(...args) : snapshot;
    };
  },
};

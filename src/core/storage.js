const HNU_STORAGE_KEYS = {
  snapshot: "hnuCoursePicker.snapshot",
  logs: "hnuCoursePicker.logs",
  state: "hnuCoursePicker.state",
  selectionMode: "hnuCoursePicker.selectionMode",
  runState: "hnuCoursePicker.runState"
};

const HnuStorage = {
  async get(key, fallback = null) {
    const result = await chrome.storage.local.get(key);
    return Object.prototype.hasOwnProperty.call(result, key) ? result[key] : fallback;
  },

  async set(key, value) {
    await chrome.storage.local.set({ [key]: value });
  },

  async remove(key) {
    await chrome.storage.local.remove(key);
  },

  async appendLog(entry) {
    const logs = await this.get(HNU_STORAGE_KEYS.logs, []);
    logs.unshift({
      time: new Date().toLocaleString(),
      ...entry
    });
    await this.set(HNU_STORAGE_KEYS.logs, logs.slice(0, 200));
  }
};

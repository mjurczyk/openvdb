const databaseName = 'openvdb-creator';
const databaseVersion = 1;
const stateKey = 'editing';

const megabyte = 1024 * 1024;

export const MAX_KEPT_FILE_SIZE = 64 * megabyte;

export const MAX_KEPT_TOTAL_SIZE = 256 * megabyte;

const sizeReason = (name) =>
  `"${name}" is larger than ${MAX_KEPT_FILE_SIZE / megabyte} MB. The page did not keep it. Drop "${name}" onto the window again.`;

const totalReason = (name) =>
  `the page keeps at most ${MAX_KEPT_TOTAL_SIZE / megabyte} MB of files. It did not keep "${name}". Drop "${name}" onto the window again.`;

const requestResult = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const transactionDone = (transaction) =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error('transaction aborted'));
  });

let databasePromise = null;

const openDatabase = () => {
  databasePromise ??= new Promise((resolve) => {
    let request = null;

    try {
      request = indexedDB.open(databaseName, databaseVersion);
    } catch (error) {
      console.warn('Creator: no IndexedDB. The editing state is not kept.', error);
      resolve(null);
      return;
    }

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains('state')) database.createObjectStore('state');
      if (!database.objectStoreNames.contains('files')) {
        database.createObjectStore('files', { keyPath: 'name' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      console.warn(
        'Creator: could not open IndexedDB. The editing state is not kept.',
        request.error,
      );
      resolve(null);
    };
  });

  return databasePromise;
};

export const readEditingState = async () => {
  const database = await openDatabase();

  if (!database) {
    return null;
  }

  const transaction = database.transaction(['state', 'files'], 'readonly');
  const [state, records] = await Promise.all([
    requestResult(transaction.objectStore('state').get(stateKey)),
    requestResult(transaction.objectStore('files').getAll()),
  ]);

  if (!state) {
    return null;
  }

  const files = records.map(
    ({ name, type, lastModified, blob }) => new File([blob], name, { type, lastModified }),
  );

  return { state, files };
};

export const selectKeptFiles = (files) => {
  const kept = [];
  const notKept = {};
  let total = 0;

  files.forEach((file) => {
    if (file.size > MAX_KEPT_FILE_SIZE) {
      notKept[file.name] = sizeReason(file.name);
    } else if (total + file.size > MAX_KEPT_TOTAL_SIZE) {
      notKept[file.name] = totalReason(file.name);
    } else {
      total += file.size;
      kept.push(file);
    }
  });

  return { kept, notKept };
};

const isSameFile = (record, file) =>
  record.size === file.size &&
  record.lastModified === file.lastModified &&
  record.type === file.type;

let writeQueue = Promise.resolve();

export const writeEditingState = (state, files) => {
  writeQueue = writeQueue
    .then(async () => {
      const database = await openDatabase();

      if (!database) {
        return;
      }

      const transaction = database.transaction(['state', 'files'], 'readwrite');
      const done = transactionDone(transaction);
      const fileStore = transaction.objectStore('files');
      const names = new Set(files.map(({ name }) => name));

      transaction.objectStore('state').put(state, stateKey);

      fileStore.getAll().onsuccess = ({ target: { result: records } }) => {
        records
          .filter(({ name }) => !names.has(name))
          .forEach(({ name }) => fileStore.delete(name));

        files.forEach((file) => {
          const record = records.find(({ name }) => name === file.name);

          if (record && isSameFile(record, file)) {
            return;
          }

          fileStore.put({
            name: file.name,
            type: file.type,
            size: file.size,
            lastModified: file.lastModified,
            blob: file,
          });
        });
      };

      await done;
    })
    .catch((error) => console.error('Creator: could not keep the editing state', error));

  return writeQueue;
};

// NOTE Editing state of the Creator demo in IndexedDB. The user can close the page and continue the editing later.
// NOTE Without IndexedDB (private mode, blocked storage) the demo works and keeps nothing.

const databaseName = 'openvdb-creator';
const databaseVersion = 1;
const stateKey = 'editing';

const megabyte = 1024 * 1024;

// NOTE A file larger than this is a giant asset. It is never kept.
export const MAX_KEPT_FILE_SIZE = 64 * megabyte;

// NOTE All kept files together. More files are not kept.
export const MAX_KEPT_TOTAL_SIZE = 256 * megabyte;

// NOTE Message for a file that was not kept. The user must drop it again after a reload.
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

// NOTE Resolves null when the browser has no IndexedDB or does not open it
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

// NOTE Resolves { state, files } or null. state is the last saved object. files are the kept dropped files.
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

// NOTE Splits the files into the files to keep and the reasons for the others, by name. The order sets the priority.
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

// NOTE The same file is not written again
const isSameFile = (record, file) =>
  record.size === file.size &&
  record.lastModified === file.lastModified &&
  record.type === file.type;

// NOTE Writes are one after the other. The last write wins.
let writeQueue = Promise.resolve();

// NOTE Saves the state and makes the kept files the same as files. Other kept files are removed. One transaction.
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

      // NOTE The writes are in the success callback. After the callback the transaction can close.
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

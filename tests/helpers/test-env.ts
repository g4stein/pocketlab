/** Loaded before every test file (npm test --import): tests never touch real storage. Works the same on Windows. */
process.env.POCKETLAB_STORE_DRIVER = "memory";

// Keep browser regressions independent of live data providers.
global.fetch = async () => { throw new Error('Live data is disabled in regression tests'); };

const { startServer } = require(process.argv[2]);
startServer({ port: 0, host: '127.0.0.1', background: false }).then(address => {
  console.log('TEST_SERVER=' + address.port);
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

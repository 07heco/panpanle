if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Usage: node scripts/fix-equity-gap.js [--dry-run]');
  process.exit(0);
}
require('./rebuild-equity');

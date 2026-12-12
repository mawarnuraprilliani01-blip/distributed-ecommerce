const { shards, SHARD_COUNT } = require('./db');

function getShardIndex(id) {
    return Number(id) % SHARD_COUNT;
}

function getShard(id) {
    return shards[getShardIndex(id)];
}

function getShardNumber(id) {
    return getShardIndex(id) + 1;
}

module.exports = {
    getShard,
    getShardIndex,
    getShardNumber
};

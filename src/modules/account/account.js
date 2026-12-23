const argon2 = require('argon2');

// owasp's 19 MB setting. the package default takes 64 MB a hash, and 4 signups at once took 257 of the box's 512.
// an old hash still verifies, at the cost it was made with, so they also go one at a time
const COST = { memoryCost: 19456, timeCost: 2, parallelism: 1 };
let last = Promise.resolve();
const oneAtATime = fn => (last = last.then(fn, fn));

class Account {
    constructor(name) {
        this.uid = null;
        this.name = name;
        this.passwordHash = null;
        this.createdAt = Date.now();
    }

    //

    async setPassword(plainPassword) {
        if (!plainPassword) throw new Error("Password required");
        this.passwordHash = await oneAtATime(() => argon2.hash(plainPassword, COST));
    }

    async verifyPassword(plainPassword) {
        if (!this.passwordHash) return false;
        return await oneAtATime(() => argon2.verify(this.passwordHash, plainPassword));
    }

    //

    // doc id is the uid, older docs have the field as null
    static fromData(data, id) {
        const acc = new Account(data.name);
        acc.uid = Number(id);
        acc.createdAt = data.createdAt;
        acc.passwordHash = data.passwordHash;
        return acc;
    }

    serialize() {
        return {
            uid: this.uid,
            name: this.name,
            createdAt: this.createdAt,
            passwordHash: this.passwordHash
        };
    }
}

module.exports = Account;

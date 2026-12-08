import { inject } from "vitest";

process.env.MONGODB_URI = inject("mongoUri");
delete process.env.MONGODB_URL;
process.env.MONGODB_DB = `pairly_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
process.env.TOKEN_PEPPER = "test-pepper-0123456789abcdef0123456789abcdef";
process.env.ROOM_IDLE_MINUTES = "30";
process.env.ROOM_MAX_HOURS = "24";

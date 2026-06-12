import dgram from "node:dgram";

const NTP_EPOCH_OFFSET_SECONDS = 2208988800;

export function readNtpTimestamp(buffer, offset) {
  const seconds = buffer.readUInt32BE(offset);
  const fraction = buffer.readUInt32BE(offset + 4);
  return (seconds - NTP_EPOCH_OFFSET_SECONDS) * 1000 +
    (fraction * 1000) / 0x100000000;
}

function writeNtpTimestamp(buffer, offset, unixMs) {
  const ntpSeconds = unixMs / 1000 + NTP_EPOCH_OFFSET_SECONDS;
  const seconds = Math.floor(ntpSeconds);
  const fraction = Math.floor((ntpSeconds - seconds) * 0x100000000);
  buffer.writeUInt32BE(seconds >>> 0, offset);
  buffer.writeUInt32BE(fraction >>> 0, offset + 4);
}

export function calculateNtpSample(clientSentAt, serverReceivedAt, serverSentAt, clientReceivedAt) {
  return {
    offsetMs: ((serverReceivedAt - clientSentAt) + (serverSentAt - clientReceivedAt)) / 2,
    roundTripMs: (clientReceivedAt - clientSentAt) - (serverSentAt - serverReceivedAt)
  };
}

export function queryNtpHost(host, timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const packet = Buffer.alloc(48);
    let settled = false;
    let clientSentAt = 0;

    packet[0] = 0x23;

    const finish = (error, result) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // The socket may fail before its implicit bind completes.
      }

      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error(`NTP request to ${host} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    socket.once("error", (error) => finish(error));
    socket.once("message", (message) => {
      const clientReceivedAt = Date.now();

      if (message.length < 48) {
        finish(new Error(`NTP response from ${host} was only ${message.length} bytes.`));
        return;
      }

      const serverReceivedAt = readNtpTimestamp(message, 32);
      const serverSentAt = readNtpTimestamp(message, 40);
      const sample = calculateNtpSample(
        clientSentAt,
        serverReceivedAt,
        serverSentAt,
        clientReceivedAt
      );

      finish(null, {
        host,
        ...sample
      });
    });

    clientSentAt = Date.now();
    writeNtpTimestamp(packet, 40, clientSentAt);
    socket.send(packet, 123, host, (error) => {
      if (error) {
        finish(error);
      }
    });
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function synchronizeClock(options = {}) {
  const hosts = Array.isArray(options.hosts) && options.hosts.length
    ? options.hosts
    : [
        "ntp.aliyun.com",
        "time1.cloud.tencent.com",
        "time.windows.com"
      ];
  const timeoutMs = Math.max(200, Number(options.timeoutMs ?? 800));
  const attempts = Math.max(1, Number(options.attempts ?? 2));
  const requests = [];

  for (const host of hosts) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      requests.push(queryNtpHost(host, timeoutMs));
    }
  }

  const settled = await Promise.allSettled(requests);
  const samples = settled
    .filter((item) => item.status === "fulfilled")
    .map((item) => item.value)
    .filter((sample) =>
      Number.isFinite(sample.offsetMs) &&
      Number.isFinite(sample.roundTripMs) &&
      sample.roundTripMs >= 0 &&
      sample.roundTripMs < timeoutMs * 2
    );

  if (!samples.length) {
    return {
      offsetMs: 0,
      samples: [],
      synchronized: false
    };
  }

  const fastest = [...samples]
    .sort((a, b) => a.roundTripMs - b.roundTripMs)
    .slice(0, Math.min(3, samples.length));

  return {
    offsetMs: median(fastest.map((sample) => sample.offsetMs)),
    samples,
    synchronized: true
  };
}

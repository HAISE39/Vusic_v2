import { getSharedStreamer } from '../room.js';

export function registerStream(bot) {
  bot.command(
    'stream',
    {
      description: 'Show the permanent MyRadioStream HTTPS URL and status',
      aliases: ['url', 'radioinfo'],
      sources: ['room'],
      cooldown: 2000,
    },
    (ctx) => {
      const streamer = getSharedStreamer();
      if (!streamer) {
        return ctx.reply(
          'MyRadioStream is not configured. Set ICECAST_HOST, ICECAST_PORT, and ICECAST_PASSWORD in .env.'
        );
      }
      return ctx.reply(
        `Stream [${streamer.status.toUpperCase()}] ${streamer.config.bitrate}kbps MP3: ${streamer.listenUrl}`
      );
    }
  );

  bot.command(
    'reconnect',
    {
      description: 'Reconnect the MyRadioStream/Icecast audio source',
      permission: 'moderator',
      sources: ['room'],
      cooldown: 5000,
    },
    async (ctx) => {
      const streamer = getSharedStreamer();
      if (!streamer) {
        return ctx.reply('MyRadioStream is not configured.');
      }
      const ok = await streamer.reconnect();
      return ctx.reply(
        ok ? `Reconnected to ${streamer.config.host}:${streamer.config.port}.` : 'Reconnect failed. Check the console log.'
      );
    }
  );
}

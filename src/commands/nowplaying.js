import { NO_RADIO_REPLY } from '../room.js';
import { formatDuration } from './request.js';

export function registerNowPlaying(bot, getController) {
  bot.command(
    'nowplaying',
    {
      description: 'Show the track that is playing',
      aliases: ['np', 'playing'],
      sources: ['room'],
      cooldown: 1000,
    },
    async (ctx) => {
      const controller = await getController(ctx.source);
      if (!controller) return ctx.reply(NO_RADIO_REPLY);

      const current = controller.current;
      if (!current) return ctx.reply('Nothing is playing.');

      const progress =
        current.duration > 0
          ? ` (${formatDuration(Math.min(controller.elapsedSeconds, current.duration))} / ${formatDuration(current.duration)})`
          : '';
      const status = controller.paused ? ' [Paused]' : '';
      const waiting = controller.queue.size;
      return ctx.reply(
        `Now playing: ${current.title}${progress}${status}${waiting > 0 ? ` (${waiting} in queue)` : ''}`
      );
    }
  );
}

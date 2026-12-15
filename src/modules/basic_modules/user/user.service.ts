/* eslint-disable @typescript-eslint/no-explicit-any */
import bcrypt from "bcrypt";

import fs from "fs";
import httpStatus from "http-status";
import path from "path";
import jwt from "jsonwebtoken";
import queryBuilder from "../../../builder/queryBuilder";
import { JWT_SECRET_KEY, } from "../../../config";
import AppError from "../../../errors/AppError";
import { sendEmail, sendRegistationOtpEmail, } from "./sendEmail";
import { IUser, } from "./user.interface";
import { OTPModel, UserModel } from "./user.model";
import {
  PurchaseModel,
  SubscriptionModel,
} from "../subscription/subscription.model";
import { buildPlanSnapshot } from "../../../utils/planSnapshot";
import { activateNewPurchase } from "../../../utils/purchaseHelper";
import { autoActivateWelcomeTrial } from "../subscription/subscription.service";
import { assignVerificationOrderOnVerify } from "../../../utils/welcomeTrial";

export const generateToken = (payload: any): string => {
  return jwt.sign(payload, JWT_SECRET_KEY as string, { expiresIn: "7d" });
};
export const hashPassword = async (password: string): Promise<string> => {
  return bcrypt.hash(password, 12);
};
export const getStoredOTP = async (email: string): Promise<string | null> => {
  const otpRecord = await OTPModel.findOne({ email });
  return otpRecord ? otpRecord.otp : null;
};
export const generateOTP = (): string => {
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  console.log(otp);
  return otp
};
export const findUserByEmail = async (email: string): Promise<IUser | null> => {
  return UserModel.findOne({ email }).select('+password');
};

export const findUserById = async (id: string): Promise<IUser | null> => {
  return UserModel.findById(id);
};
export const saveOTP = async (email: string, otp: string): Promise<void> => {
  await OTPModel.findOneAndUpdate(
    { email },
    { otp, expiresAt: new Date(Date.now() + 10 * 60 * 1000) },
    { upsert: true, new: true },
  );
};

/** Copies only the listed keys, so clients can never set role, isVerify, subscription fields etc. */
const pickFields = (source: any, keys: string[]) => {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source?.[key] !== undefined) out[key] = source[key];
  }
  return out;
};

const createUserDB = async (rawPayload: IUser) => {
  const payload = pickFields(rawPayload, [
    "firstName", "lastName", "name", "email", "password", "confirmPassword", "phone", "address",
  ]) as unknown as IUser;
  const isUserRegistered = await UserModel.findOne({ email: payload.email });
  const { password, confirmPassword } = payload;
  if (isUserRegistered && isUserRegistered.isVerify === true) {
    throw new AppError(httpStatus.BAD_REQUEST, "You already have an account.");
  }
  if (password !== confirmPassword) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Passwords do not match');
  }

  if (isUserRegistered && isUserRegistered.isVerify === false) {
    await UserModel.findOneAndUpdate(
      { email: payload.email },
      payload,
      { new: true, upsert: true }
    );
  } else if (!isUserRegistered) {
    await UserModel.create(payload);
  }
  const email = payload.email;
  const otp = generateOTP();
   console.log(otp);
  await saveOTP(email, otp);
  await sendRegistationOtpEmail(otp, email);

  const token = jwt.sign({ email }, JWT_SECRET_KEY as string, { expiresIn: "7d" });

  return {
    token: token
  };
}

/**
 * Marks a user as verified and runs the post-verification side effects
 * (verification order + welcome trial). Shared by the OTP flow and the
 * admin manual-verification flow so both behave identically.
 */
const markUserVerified = async (user: IUser) => {
  let verificationOrder: number | undefined;
  if (user.role === "user" && !user.isDeleted) {
    // Reuse an existing order (e.g. user was un-verified then re-verified by
    // an admin) so the global verified-user counter is not incremented twice.
    verificationOrder =
      user.verificationOrder && user.verificationOrder > 0
        ? user.verificationOrder
        : await assignVerificationOrderOnVerify();
  }

  const result = await UserModel.findByIdAndUpdate(
    user._id,
    {
      isVerify: true,
      ...(verificationOrder ? { verificationOrder } : {}),
    },
    { new: true },
  );

  // Any outstanding registration codes are no longer needed.
  await OTPModel.deleteMany({ email: user.email });

  if (result?.role === "user" && !result.isDeleted) {
    await autoActivateWelcomeTrial(String(result._id), verificationOrder);
  }

  return result;
};

const verifyOtpDB = async (email: string) => {
  const user = await UserModel.findOne({ email: email })
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.")
  }
  if (user.isVerify) {
    throw new AppError(httpStatus.BAD_REQUEST, "Alredy verified")
  }

  const result = await markUserVerified(user);

  return {
    _id: result._id,
    email: result.email
  }
}

const adminSetUserVerificationDB = async (userId: string, isVerify: boolean) => {
  const user = await findUserById(userId);
  if (!user || user.isDeleted) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Cannot change verification of an admin user.");
  }
  if (user.isVerify === isVerify) {
    throw new AppError(
      httpStatus.BAD_REQUEST,
      isVerify ? "User is already verified." : "User is already unverified.",
    );
  }

  if (isVerify) {
    await markUserVerified(user);
  } else {
    await UserModel.findByIdAndUpdate(userId, { isVerify: false });
  }

  return UserModel.findById(userId).select("-password");
};

const loginDB = async (email: string, password: string) => {
  const user = await findUserByEmail(email);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "This account does not exist.",
    );
  }
  if (user.isDeleted) {
    throw new AppError(httpStatus.NOT_FOUND,
      "your account is deleted by admin.",
    );
  }

  if (!user.isVerify) {
    throw new AppError(httpStatus.FORBIDDEN,
      "Email is not verified. Please verify your OTP/email first before logging in.",
    );
  }

  const isPasswordValid = await bcrypt.compare(
    password,
    user.password as string,
  );

  if (!isPasswordValid) {
    throw new AppError(httpStatus.UNAUTHORIZED,
      "Wrong password!",
    );
  }
  const userSafe = { ...user.toObject ? user.toObject() : user };
  delete userSafe.password;
  delete userSafe.isVerify;

  return userSafe;
}

const forgotPasswordDB = async (email: string) => {
  const user = await UserModel.findOne({ email: email, isVerify: true });
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "This account does not exist.",
    );
  }
  const otp = generateOTP();
  await saveOTP(email, otp);
  await sendEmail(otp, email)
}
const verifyForgotPasswordOtpDB = async (otp: string, email: string) => {
  const otpRecord = await OTPModel.findOne({ email });
  if (!otpRecord) {
    throw new AppError(httpStatus.NOT_FOUND,
      "User not found!",
    );
  }

  const currentTime = new Date();
  if (otpRecord.expiresAt < currentTime) {
    throw new AppError(httpStatus.BAD_REQUEST,
      "OTP has expired",
    );
  }

  if (otpRecord.otp !== otp) {
    throw new AppError(httpStatus.BAD_REQUEST,
      "Wrong OTP",
    );
  }

}

const resendOtpDB = async (email: string) => {

  const newOTP = generateOTP();
  await saveOTP(email, newOTP);
  await sendEmail(newOTP, email,);
}

const resetPasswordDB = async (payload: any, email: string) => {
  const user = await findUserByEmail(email);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "User not found.",
    );
  }
  if (payload.confirmPassword !== payload.password) {
    throw new AppError(httpStatus.BAD_REQUEST, 'Passwords do not match');
  }
  await UserModel.findOneAndUpdate({ email: email }, payload, { new: true });
}

const changePasswordDB = async (payload: any, email: string) => {
  const { oldPassword, newPassword, confirmPassword } = payload
  if (!oldPassword || !newPassword || !confirmPassword) {
    throw new AppError(httpStatus.BAD_REQUEST,
      "Please provide oldPassword, newPassword, and confirmPassword.",
    );
  }
  const user = await findUserByEmail(email);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "User not found.",
    );
  }
  const isMatch = await bcrypt.compare(oldPassword, user.password as string);
  if (!isMatch) {
    throw new AppError(httpStatus.BAD_REQUEST,
      "Old password is incorrect.",
    );
  }

  if (newPassword !== confirmPassword) {
    throw new AppError(httpStatus.BAD_REQUEST,
      "New password and confirm password do not match.",
    );
  }
  await UserModel.findOneAndUpdate({ email: email }, { password: newPassword }, { new: true });
}

const updateUserDB = async (payload: IUser, file: any, userId: string) => {

  const user = await findUserById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "User not found.",
    );
  }

  // Email is the login and was verified by OTP, so it can't be changed here.
  if (payload.email && String(payload.email).trim().toLowerCase() !== String(user.email).toLowerCase()) {
    throw new AppError(httpStatus.BAD_REQUEST, "Email can't be changed.");
  }

  // Only profile fields: never role, isVerify, status, subscription data or password.
  const updateData: any = pickFields(payload, ["firstName", "lastName", "name", "phone", "address"]);
  if (payload.name && !payload.firstName && !payload.lastName) {
    const nameParts = payload.name.trim().split(/\s+/);
    updateData.firstName = nameParts[0] || "";
    updateData.lastName = nameParts.slice(1).join(" ") || "";
    updateData.name = payload.name.trim();
  }
  if (file) {
    updateData.image = {
      path: String(file.path).replace(/\\/g, "/"),
      publicFileURL: `/images/${file.filename}`,
    };
  }
  const previousImagePath = file ? user.image?.path : undefined;
  const result = await UserModel.findByIdAndUpdate(userId, updateData, { new: true });

  // Remove the replaced photo from disk (only inside the project folder).
  if (previousImagePath) {
    const resolved = path.resolve(process.cwd(), previousImagePath.replace(/\\/g, "/"));
    if (resolved.startsWith(process.cwd() + path.sep)) fs.promises.unlink(resolved).catch(() => undefined);
  }
  const updateUser = { ...result.toObject ? result.toObject() : result };
  delete updateUser.password;
  delete updateUser.isVerify;

  return updateUser;
}

const myProfileDB = async (userId: string) => {
  const user = await UserModel.findById(userId).select('-password -isVerify');
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND,
      "User not found.",
    );
  }
  return user
}
const allUserDB = async (query: Record<string, unknown>,) => {
  const baseFilter: Record<string, unknown> = { role: "user", isDeleted: false };
  if (query.subscriptionType) {
    baseFilter.subscriptionType = query.subscriptionType;
  }
  // Optional verification filter: ?isVerify=true | false
  const { isVerify, ...restQuery } = query;
  if (isVerify === "true" || isVerify === true) {
    baseFilter.isVerify = true;
  } else if (isVerify === "false" || isVerify === false) {
    baseFilter.isVerify = { $ne: true };
  }
  query = restQuery;

  const userQuery = new queryBuilder(UserModel.find(baseFilter).select('-password'), query)
    .search(["firstName", "lastName", "name", "email"] as any)
    .filter()
    .sort()
  const { totalData } = await userQuery.paginate(UserModel.find(baseFilter))
  const user = await userQuery.modelQuery.exec()
  const currentPage = Number(query?.page) || 1;
  const limit = Number(query.limit) || 10;
  const pagination = userQuery.calculatePagination({
    totalData,
    currentPage,
    limit,
  });
  return { pagination, user, };
}

const adminUpdateUserDB = async (userId: string, payload: Partial<IUser>) => {
  const user = await findUserById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Cannot update an admin user.");
  }

  const updateData: Record<string, unknown> = {};

  if (payload.name) {
    const nameParts = payload.name.trim().split(/\s+/);
    updateData.firstName = nameParts[0] || "";
    updateData.lastName = nameParts.slice(1).join(" ") || "";
    updateData.name = payload.name.trim();
  }
  if (payload.firstName !== undefined) updateData.firstName = payload.firstName;
  if (payload.lastName !== undefined) updateData.lastName = payload.lastName;
  if (payload.email) {
    const existingEmail = await UserModel.findOne({ email: payload.email });
    if (existingEmail && String(existingEmail._id) !== String(userId)) {
      throw new AppError(httpStatus.BAD_REQUEST, "Email is already in use.");
    }
    updateData.email = payload.email;
  }
  if (payload.subscriptionType) updateData.subscriptionType = payload.subscriptionType;
  if (payload.subscriptionStatus) updateData.subscriptionStatus = payload.subscriptionStatus;
  if (payload.status) updateData.status = payload.status;

  const result = await UserModel.findByIdAndUpdate(userId, updateData, { new: true }).select('-password -isVerify');
  return result;
};

const upgradeUserSubscriptionDB = async (
  userId: string,
  subscriptionType: "VIP" | "Forex" | "Crypto",
) => {
  const user = await findUserById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Cannot update an admin user.");
  }

  const subscription = await SubscriptionModel.findOne({
    name: subscriptionType,
    isActive: { $ne: false },
  });
  if (!subscription) {
    throw new AppError(httpStatus.NOT_FOUND, "Subscription plan not found.");
  }

  const endDate = new Date();
  endDate.setDate(endDate.getDate() + 30);

  const purchase = await activateNewPurchase(userId, {
    subscriptionId: subscription._id,
    subscriptionName: subscription.name,
    planSnapshot: buildPlanSnapshot(subscription, "monthly"),
    isFreeTrial: false,
    paymentStatus: "completed",
    isActive: true,
    amount: 0,
    startDate: new Date(),
    endDate,
    billingCycle: "monthly",
  });

  const result = await UserModel.findByIdAndUpdate(
    userId,
    {
      subscriptionType,
      subscriptionStatus: "active",
      subscriptionEndDate: endDate,
      currentSubscription: purchase._id,
    },
    { new: true },
  ).select('-password -isVerify');

  return result;
};

const extendUserSubscriptionDB = async (userId: string, days: number) => {
  const user = await findUserById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Cannot update an admin user.");
  }

  const baseDate =
    user.subscriptionEndDate && user.subscriptionEndDate > new Date()
      ? new Date(user.subscriptionEndDate)
      : new Date();
  baseDate.setDate(baseDate.getDate() + days);

  const result = await UserModel.findByIdAndUpdate(
    userId,
    {
      subscriptionEndDate: baseDate,
      subscriptionStatus: user.subscriptionStatus === "expired" ? "active" : user.subscriptionStatus,
    },
    { new: true },
  ).select('-password -isVerify');

  if (user.currentSubscription) {
    await PurchaseModel.findByIdAndUpdate(user.currentSubscription, {
      endDate: baseDate,
    });
  }

  return result;
};

const toggleUserBlockDB = async (userId: string) => {
  const user = await findUserById(userId);
  if (!user) {
    throw new AppError(httpStatus.NOT_FOUND, "User not found.");
  }
  if (user.role === "admin") {
    throw new AppError(httpStatus.FORBIDDEN, "Cannot change status of an admin user.");
  }

  const nextStatus = user.status === "blocked" ? "active" : "blocked";
  const result = await UserModel.findByIdAndUpdate(
    userId,
    { status: nextStatus },
    { new: true },
  ).select('-password -isVerify');

  return result;
};




export const userService = {
  createUserDB,
  verifyOtpDB,
  loginDB,
  forgotPasswordDB,
  verifyForgotPasswordOtpDB,
  resendOtpDB,
  resetPasswordDB,
  changePasswordDB,
  updateUserDB,
  myProfileDB,
  allUserDB,
  adminUpdateUserDB,
  adminSetUserVerificationDB,
  upgradeUserSubscriptionDB,
  extendUserSubscriptionDB,
  toggleUserBlockDB,
}


export const userDelete = async (id: string): Promise<void> => {
  await UserModel.findByIdAndUpdate(id, { isDeleted: true });
};




